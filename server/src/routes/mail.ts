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
import { assignToTrip, candidateTrips, completeConfig, createIncoming, effectiveMail, processIncoming, readMailConfig, readMailStatus, writeMailConfig, type MailConfig, type StoredFile } from '../mailin.ts';
import { classifyFile } from '../ai/files.ts';
import { pipeline } from 'node:stream/promises';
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
  const { db, uploadDir, mail, config, ai, sender, apns } = ctx;

  // Entries still "pending" after a restart were interrupted: they stay in the inbox to be assigned by hand.
  db.prepare("UPDATE mail_inbox SET status = 'failed', error = 'Das Lesen wurde unterbrochen. Bitte die Reise selbst wählen.' WHERE status = 'pending'").run();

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
      source: (r.source ?? 'mail') as 'mail' | 'share',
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

  /**
   * Documents without a trip (iPhone share sheet, "automatically"): multipart with up to 10 "file" parts and an optional
   * "text" field (shared text or link). They are read together like one booking mail: one fitting trip gets them, otherwise
   * they wait in the inbox. ?background=1 answers at once with 202 and notifies the user when done.
   */
  app.post<{ Querystring: { background?: string } }>('/api/mail/inbox', async (req, reply) => {
    const user = requireUser(req);
    const maxBytes = config.maxUploadMb * 1024 * 1024;
    const files: StoredFile[] = [];
    let text = '';
    const cleanup = () => files.forEach((f) => fs.rmSync(path.join(uploadDir, f.storedName), { force: true }));
    try {
      for await (const part of req.parts({ limits: { files: 10, fileSize: maxBytes, fields: 5, fieldSize: 200_000 } })) {
        if (part.type === 'field') {
          if (part.fieldname === 'text' && typeof part.value === 'string') text = part.value.trim().slice(0, 100_000);
          continue;
        }
        const id = newId();
        const target = path.join(uploadDir, id);
        await pipeline(part.file, fs.createWriteStream(target));
        const filename = path.basename(part.filename || 'Dokument').slice(0, 200);
        files.push({ storedName: id, filename, mime: part.mimetype || 'application/octet-stream', size: fs.statSync(target).size });
        if (part.file.truncated) throw new HttpError(413, `Datei ist größer als ${config.maxUploadMb} MB`);
        if (!classifyFile(part.mimetype, filename)) throw new HttpError(400, `„${filename}“ kann nicht automatisch gelesen werden (unterstützt: PDF, Bilder, E-Mail/Text).`);
      }
    } catch (err) {
      cleanup();
      if ((err as { code?: string }).code === 'FST_FILES_LIMIT') throw new HttpError(413, 'Höchstens 10 Dateien auf einmal.');
      throw err;
    }
    if (text) {
      const id = newId();
      fs.writeFileSync(path.join(uploadDir, id), text, 'utf8');
      files.unshift({ storedName: id, filename: 'Geteilter Text.txt', mime: 'text/plain', size: Buffer.byteLength(text) });
    }
    if (!files.length) throw new HttpError(400, 'Keine Datei übermittelt');
    const subject = files.find((f) => f.filename !== 'Geteilter Text.txt')?.filename ?? text.split('\n')[0]!.slice(0, 80);
    const id = createIncoming(db, { userId: user.id, subject, receivedAt: nowIso(), files, source: 'share' });
    const run = () => processIncoming({ db, uploadDir, defaultTz: config.defaultTz, extractor: ai.current(), senders: { sender, apns } }, id);
    if (req.query.background === '1') {
      void run();
      return reply.status(202).send({ id, status: 'pending' });
    }
    const outcome = await run();
    const row = db.prepare('SELECT trip_id FROM mail_inbox WHERE id = ?').get(id) as Row;
    const lead = outcome === 'assigned' ? (JSON.parse(db.prepare('SELECT files FROM mail_inbox WHERE id = ?').get(id)!.files as string) as StoredFile[])[0]!.storedName : null;
    return reply.status(201).send({ id, outcome, tripId: row.trip_id ?? null, documentId: lead });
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
