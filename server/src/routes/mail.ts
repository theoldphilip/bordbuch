/**
 * Mail inbox: admin settings of the mailbox, and per user the booking mails that could not be assigned to a trip
 * automatically (choose a trip, start a new trip from it, or delete it). The password is never returned.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../app.ts';
import { requireAdmin, requireTripRole, requireUser } from '../auth.ts';
import { assignToTrip, candidateTrips, completeConfig, effectiveMail, readMailConfig, readMailStatus, writeMailConfig, type MailConfig } from '../mailin.ts';
import type { NormalizedExtraction } from '../ai/types.ts';
import { HttpError, newId, nowIso } from '../util.ts';

type Row = Record<string, any>;
type P = { Params: { id: string } };

const configInput = z
  .object({
    host: z.string().trim().min(3).max(200).regex(/^[A-Za-z0-9.-]+$/, 'Ungültiger Servername.'),
    port: z.number().int().min(1).max(65535).default(993),
    secure: z.boolean().default(true),
    user: z.string().trim().min(1).max(200),
    /** Empty or missing = keep the stored password. */
    password: z.string().max(500).optional(),
    folder: z.string().trim().max(100).default('INBOX'),
    address: z.string().trim().toLowerCase().email('Keine gültige Mail-Adresse').max(200).nullish(),
  })
  .nullable();

export function registerMailRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, uploadDir, mail } = ctx;

  const adminView = () => {
    const stored = readMailConfig(db) as Partial<MailConfig> & { address?: string | null };
    const eff = effectiveMail(db);
    return {
      enabled: !!eff.config,
      fromEnv: eff.fromEnv,
      address: eff.address,
      host: eff.config?.host ?? stored.host ?? '',
      port: eff.config?.port ?? stored.port ?? 993,
      secure: eff.config?.secure ?? stored.secure ?? true,
      user: eff.config?.user ?? stored.user ?? '',
      folder: eff.config?.folder ?? stored.folder ?? 'INBOX',
      hasPassword: !!(eff.config?.password ?? stored.password),
      status: readMailStatus(db),
    };
  };

  app.get('/api/mail/config', async (req) => {
    requireAdmin(req);
    return adminView();
  });

  app.put('/api/mail/config', async (req) => {
    requireAdmin(req);
    const input = configInput.parse(req.body ?? null);
    if (!input) {
      writeMailConfig(db, null);
      return adminView();
    }
    const stored = readMailConfig(db);
    const password = input.password || stored.password;
    const next = completeConfig({ ...input, password });
    if (!next) throw new HttpError(400, 'Bitte ein Passwort angeben.');
    // Test the connection before anything is saved.
    try {
      const source = await mail.factory(next);
      await source.close();
    } catch (err) {
      throw new HttpError(400, `Keine Verbindung zum Postfach: ${(err as Error).message ?? String(err)}`.slice(0, 300));
    }
    writeMailConfig(db, { ...next, ...(input.address ? { address: input.address } : {}) } as MailConfig);
    return adminView();
  });

  /** Fetch now instead of waiting for the next round. */
  app.post('/api/mail/poll', async (req) => {
    requireAdmin(req);
    if (!effectiveMail(db).config) throw new HttpError(409, 'Das Postfach ist nicht eingerichtet.');
    await mail.poll();
    return adminView();
  });

  /** For every user: is the mailbox on, and to which address booking mails are forwarded. */
  app.get('/api/mail/info', async (req) => {
    requireUser(req);
    const eff = effectiveMail(db);
    return { enabled: !!eff.config, address: eff.address };
  });

  const inboxView = (r: Row, userId: string) => {
    const analysis = r.analysis ? (JSON.parse(r.analysis) as NormalizedExtraction) : null;
    return {
      id: r.id,
      subject: r.subject,
      receivedAt: r.received_at,
      status: r.status as 'pending' | 'analyzed' | 'stored' | 'failed',
      error: r.error,
      files: (JSON.parse(r.files) as { filename: string }[]).map((f) => f.filename),
      summary: analysis?.summary ?? null,
      proposals: analysis ? analysis.items.length + (analysis.cruise ? 1 : 0) : 0,
      suggestedTripTitle: analysis?.suggestedTripTitle ?? null,
      cruise: !!analysis?.cruise,
      /** Trips whose dates fit (more than one, or none, is why it waits here). */
      candidates: analysis ? candidateTrips(db, userId, analysis) : [],
    };
  };

  const ownRow = (id: string, userId: string): Row => {
    const r = db.prepare("SELECT * FROM mail_inbox WHERE id = ? AND user_id = ? AND status != 'assigned'").get(id, userId) as Row | undefined;
    if (!r) throw new HttpError(404, 'Mail nicht gefunden');
    if (r.status === 'pending') throw new HttpError(409, 'Die Mail wird gerade gelesen.');
    return r;
  };

  app.get('/api/mail/inbox', async (req) => {
    const user = requireUser(req);
    const rows = db.prepare("SELECT * FROM mail_inbox WHERE user_id = ? AND status != 'assigned' ORDER BY received_at DESC").all(user.id) as Row[];
    return rows.map((r) => inboxView(r, user.id));
  });

  app.post<P>('/api/mail/inbox/:id/assign', async (req) => {
    const user = requireUser(req);
    const { tripId } = z.object({ tripId: z.string().min(1) }).parse(req.body ?? {});
    ownRow(req.params.id, user.id);
    requireTripRole(db, tripId, user.id, 'editor');
    const documentId = assignToTrip(db, req.params.id, tripId);
    return { tripId, documentId };
  });

  app.post<P>('/api/mail/inbox/:id/new-trip', async (req, reply) => {
    const user = requireUser(req);
    const { title } = z.object({ title: z.string().trim().max(120).optional() }).parse(req.body ?? {});
    const r = ownRow(req.params.id, user.id);
    const analysis = r.analysis ? (JSON.parse(r.analysis) as NormalizedExtraction) : null;
    const name = title || analysis?.suggestedTripTitle || r.subject.slice(0, 120) || 'Neue Reise';
    const tripId = newId();
    const now = nowIso();
    db.prepare(
      `INSERT INTO trips (id, title, kind, start_date, end_date, notes, color, created_by, created_at, updated_at)
       VALUES (?, ?, ?, NULL, NULL, NULL, NULL, ?, ?, ?)`,
    ).run(tripId, name, analysis?.cruise ? 'cruise' : 'roundtrip', user.id, now, now);
    db.prepare("INSERT INTO trip_members (trip_id, user_id, role) VALUES (?, ?, 'owner')").run(tripId, user.id);
    const documentId = assignToTrip(db, req.params.id, tripId);
    return reply.status(201).send({ tripId, documentId });
  });

  app.delete<P>('/api/mail/inbox/:id', async (req, reply) => {
    const user = requireUser(req);
    const r = ownRow(req.params.id, user.id);
    for (const f of JSON.parse(r.files) as { storedName: string }[]) fs.rmSync(path.join(uploadDir, f.storedName), { force: true });
    db.prepare('DELETE FROM mail_inbox WHERE id = ?').run(r.id);
    return reply.status(204).send();
  });
}
