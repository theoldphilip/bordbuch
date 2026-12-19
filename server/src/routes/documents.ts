/**
 * Document inbox: upload a travel document, let the AI read it, review the proposals, apply them.
 * Nothing the AI returns is written to trips or items without an explicit apply call from a user
 * with edit rights, and apply validates everything again like any other edit.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../app.ts';
import { describeAiError } from '../ai/anthropic.ts';
import { classifyFile } from '../ai/files.ts';
import { normalizeExtraction } from '../ai/normalize.ts';
import { acceptSuggestions } from '../ai/research.ts';
import { buildProposals } from '../ai/proposals.ts';
import { ExtractionError, type ExtractionContext, type NormalizedExtraction, type ResearchData } from '../ai/types.ts';
import { requireTripRole, requireUser } from '../auth.ts';
import { PROVIDER_LABEL } from '../ai/providers.ts';
import { tx } from '../db.ts';
import { applyAnalysis, applyInput, autoMessage, groupMembers as membersOf, tryAutoApply, undoAutoApply } from '../apply.ts';
import { attachmentsWithItems, loadCruises, loadItems, loadTrip } from '../model.ts';
import { HttpError, newId, nowIso } from '../util.ts';
import { receiveUpload } from './attachments.ts';
import { forgetIndex } from '../docsearch.ts';
import { deliverToUser } from '../push.ts';
import { readSettings } from '../settings.ts';

/** Optional start options: what to research and a page to read first (only http/https, the model reads it, not this server). */
const researchStartInput = z.object({
  mode: z.enum(['gaps', 'route']).default('gaps'),
  url: z
    .string()
    .trim()
    .max(500)
    .url()
    .refine((u) => /^https?:\/\//i.test(u), 'Nur Internetadressen mit http oder https')
    .nullish()
    .transform((v) => v || null),
});

type Row = Record<string, any>;

export function registerDocumentRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, uploadDir, config, sender, apns, ai } = ctx;

  // A restart can interrupt a running analysis; don't leave it "pending" forever.
  db.prepare(
    `UPDATE attachments SET analysis_status = 'failed', analysis_error = 'Die Analyse wurde unterbrochen. Bitte erneut starten.'
      WHERE analysis_status = 'pending'`,
  ).run();

  // The same for a web research that was running when the server stopped.
  for (const r of db.prepare(`SELECT id, analysis FROM attachments WHERE analysis_status = 'done' AND analysis LIKE '%"status":"pending"%'`).all() as Row[]) {
    try {
      const a = JSON.parse(r.analysis) as NormalizedExtraction;
      if (a.research?.status === 'pending') {
        a.research = { ...a.research, status: 'failed', error: 'Die Recherche wurde unterbrochen. Bitte erneut starten.', finishedAt: new Date().toISOString() };
        db.prepare('UPDATE attachments SET analysis = ? WHERE id = ?').run(JSON.stringify(a), r.id);
      }
    } catch {
      /* leave it alone */
    }
  }

  const attachmentRow = (id: string): Row => {
    const row = db.prepare('SELECT * FROM attachments WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw new HttpError(404, 'Dokument nicht gefunden');
    return row;
  };
  const setStatus = (id: string, status: string | null, error: string | null = null) =>
    db.prepare('UPDATE attachments SET analysis_status = ?, analysis_error = ? WHERE id = ?').run(status, error, id);

  function contextFor(tripId: string, purpose: string | null = null): ExtractionContext {
    const trip = loadTrip(db, tripId);
    return {
      ...(purpose === 'receipt' ? { receipt: true } : {}),
      today: new Date().toISOString().slice(0, 10),
      defaultTz: config.defaultTz,
      tripTitle: trip.title,
      tripKind: trip.kind,
      ships: loadCruises(db, tripId).map((c) => c.shipName),
      cruiseDays: loadCruises(db, tripId).flatMap((c) =>
        c.days.map((d) => ({ id: d.id, date: d.date, kind: d.kind, portName: d.portName, country: d.country, shipName: c.shipName })),
      ),
    };
  }

  /** Files that were analysed together with this one (see POST .../documents/group). */
  const groupMembers = (leadId: string, tripId: string): Row[] => membersOf(db, leadId, tripId);

  /** Runs the analysis and stores the result. Never throws: failures are stored on the attachment. */
  async function analyze(id: string): Promise<void> {
    const row = attachmentRow(id);
    const extractor = ai.current();
    if (!extractor) return;
    if (!classifyFile(row.mime, row.filename)) return;
    setStatus(id, 'pending');
    try {
      const rows = [row, ...groupMembers(id, row.trip_id)];
      const files = rows.map((r) => ({ data: fs.readFileSync(path.join(uploadDir, r.stored_name)), mime: r.mime as string, filename: r.filename as string }));
      const context = contextFor(row.trip_id, row.purpose ?? null);
      const result = await extractor.extract({ files, context });
      const normalized = normalizeExtraction(result, context, extractor.model);
      db.prepare("UPDATE attachments SET analysis = ?, analysis_status = 'done', analysis_error = NULL WHERE id = ?").run(
        JSON.stringify(normalized),
        id,
      );
      forgetIndex(db, id); // the content search picks up what the analysis read
    } catch (err) {
      app.log.warn({ err }, 'Dokument-Analyse fehlgeschlagen');
      setStatus(id, 'failed', describeAiError(err));
    }
  }

  const view = (id: string) => attachmentsWithItems(db, [attachmentRow(id)])[0]!;

  /**
   * After a background analysis (upload from the iPhone share sheet): apply it when safe and switched on (1.5.0), then tell the
   * uploader what was applied, that the proposals are ready, or what went wrong. Only to the uploader and only when notifications are on for the account. Never throws.
   */
  async function announceAnalysis(id: string, userId: string): Promise<void> {
    try {
      const settings = readSettings(db, userId);
      const row = attachmentRow(id);
      // Automatically when safe and switched on (1.5.0); applies also when notifications are off.
      const auto = row.analysis_status === 'done' && settings.autoApply ? tryAutoApply(db, id, userId) : null;
      if (!settings.notifications.enabled) return;
      let message: { title: string; body: string };
      if (auto) {
        message = autoMessage(row.filename, auto.titles);
      } else if (row.analysis_status === 'done') {
        const a = JSON.parse(row.analysis) as NormalizedExtraction;
        const n = a.items.length + (a.cruise ? 1 : 0);
        message = {
          title: '📄 Dokument gelesen',
          body: n === 0 ? `${row.filename}: nichts zum Übernehmen gefunden.` : `${row.filename}: ${n} ${n === 1 ? 'Vorschlag' : 'Vorschläge'} zum Prüfen.`,
        };
      } else if (row.analysis_status === 'failed') {
        message = { title: '📄 Dokument nicht gelesen', body: `${row.filename}: ${String(row.analysis_error ?? 'Fehler').slice(0, 150)}` };
      } else {
        return;
      }
      await deliverToUser(db, { sender, apns }, userId, { ...message, url: `/trips/${row.trip_id}`, tag: `doc:${id}`, documentId: id });
    } catch (err) {
      app.log.warn({ err }, 'Mitteilung zur Dokument-Analyse fehlgeschlagen');
    }
  }

  // ----- status & key check -----
  app.get('/api/ai/status', async () => {
    const extractor = ai.current();
    return { enabled: !!extractor, model: extractor?.model ?? null, providers: ai.chain().map((m) => PROVIDER_LABEL[m.id]), research: typeof extractor?.research === 'function', review: typeof extractor?.review === 'function', placeLookup: typeof extractor?.lookupPlace === 'function', entryCheck: typeof extractor?.entryCheck === 'function' };
  });

  // POST /api/ai/check is in aiConfig.ts (checks every provider).

  // ----- upload + analyse -----
  app.post<{ Params: { tripId: string }; Querystring: { itemId?: string; background?: string; receipt?: string } }>('/api/trips/:tripId/documents', async (req, reply) => {
    const user = requireUser(req);
    const { tripId } = req.params;
    requireTripRole(db, tripId, user.id, 'editor');
    const itemId = req.query.itemId || null;
    if (itemId && !db.prepare('SELECT 1 FROM items WHERE id = ? AND trip_id = ?').get(itemId, tripId)) {
      throw new HttpError(400, 'Eintrag gehört nicht zu dieser Reise');
    }
    const id = await receiveUpload(ctx, req, tripId, user.id, itemId);
    // ?receipt=1: photo of a receipt from the cost tab (1.6.0); the analysis proposes one spending entry.
    if (req.query.receipt === '1') db.prepare("UPDATE attachments SET purpose = 'receipt' WHERE id = ?").run(id);
    const extractor = ai.current();
    const row = attachmentRow(id);
    const analyzable = classifyFile(row.mime, row.filename) !== null;
    // ?background=1: answer at once (the iPhone share sheet cannot wait a minute) and report the result as a notification.
    if (extractor && analyzable && req.query.background === '1') {
      setStatus(id, 'pending');
      void analyze(id).then(() => announceAnalysis(id, user.id));
      return reply.status(202).send({ attachment: view(id), aiEnabled: true, analyzable });
    }
    if (extractor && analyzable) await analyze(id);
    return reply.status(201).send({ attachment: view(id), aiEnabled: !!extractor, analyzable });
  });

  /**
   * Analyses several already uploaded files together, as one document (e.g. three screenshots of one
   * booking page). The first id leads: it carries the proposals, the others are hidden from the inbox
   * and follow the lead when it is applied or dismissed.
   */
  app.post<{ Params: { tripId: string }; Querystring: { background?: string } }>('/api/trips/:tripId/documents/group', async (req, reply) => {
    const user = requireUser(req);
    const { tripId } = req.params;
    requireTripRole(db, tripId, user.id, 'editor');
    const extractor = ai.current();
    if (!extractor) throw new HttpError(409, 'Die Dokument-Analyse ist nicht eingerichtet. Keine KI eingerichtet (Einstellungen → KI und Dokumente).');
    const { attachmentIds } = z.object({ attachmentIds: z.array(z.string()).min(2).max(10) }).parse(req.body);
    const ids = [...new Set(attachmentIds)];
    const rows = ids.map((id) => {
      const r = db.prepare('SELECT * FROM attachments WHERE id = ? AND trip_id = ?').get(id, tripId) as Row | undefined;
      if (!r) throw new HttpError(400, 'Ein Dokument gehört nicht zu dieser Reise');
      if (!classifyFile(r.mime, r.filename)) throw new HttpError(400, `„${r.filename}“ kann nicht automatisch gelesen werden (unterstützt: PDF, Bilder, E-Mail/Text).`);
      if (r.analysis_status === 'pending') throw new HttpError(409, 'Eines der Dokumente wird gerade analysiert.');
      return r;
    });
    const lead = rows[0]!.id as string;
    tx(db, () => {
      for (const m of rows.slice(1)) {
        db.prepare("UPDATE attachments SET analysis_status = 'grouped', analysis = ?, analysis_error = NULL WHERE id = ?").run(JSON.stringify({ groupLead: lead }), m.id);
      }
      db.prepare('UPDATE attachments SET analysis = NULL WHERE id = ?').run(lead);
    });
    const memberIds = rows.slice(1).map((r) => r.id as string);
    // ?background=1 like the single upload: answer at once, notify the user when the proposals are ready.
    if (req.query.background === '1') {
      setStatus(lead, 'pending');
      void analyze(lead).then(() => announceAnalysis(lead, user.id));
      return reply.status(202).send({ attachment: view(lead), memberIds });
    }
    await analyze(lead);
    return { attachment: view(lead), memberIds };
  });

  app.post<{ Params: { id: string } }>('/api/attachments/:id/analyze', async (req) => {
    const user = requireUser(req);
    const row = attachmentRow(req.params.id);
    requireTripRole(db, row.trip_id, user.id, 'editor');
    const extractor = ai.current();
    if (!extractor) throw new HttpError(409, 'Die Dokument-Analyse ist nicht eingerichtet. Keine KI eingerichtet (Einstellungen → KI und Dokumente).');
    if (!classifyFile(row.mime, row.filename)) throw new HttpError(400, 'Dieser Dateityp kann nicht automatisch gelesen werden.');
    if (row.analysis_status === 'pending') throw new HttpError(409, 'Die Analyse läuft bereits.');
    await analyze(req.params.id);
    return view(req.params.id);
  });

  // ----- proposals -----
  app.get<{ Params: { id: string } }>('/api/attachments/:id/analysis', async (req) => {
    const user = requireUser(req);
    const row = attachmentRow(req.params.id);
    requireTripRole(db, row.trip_id, user.id, 'viewer');
    if (!row.analysis) throw new HttpError(404, 'Für dieses Dokument liegt keine Analyse vor');
    const normalized = JSON.parse(row.analysis) as NormalizedExtraction;
    return {
      status: row.analysis_status,
      attachment: view(req.params.id),
      files: [row, ...groupMembers(req.params.id, row.trip_id)].map((r) => ({ id: r.id as string, filename: r.filename as string })),
      research: normalized.research ?? null,
      ...buildProposals(normalized, { items: loadItems(db, row.trip_id), cruises: loadCruises(db, row.trip_id) }),
    };
  });

  // ----- optional web research for gaps (runs in the background, shown for review first) -----
  const readAnalysis = (row: Row): NormalizedExtraction => {
    if (row.analysis_status !== 'done' || !row.analysis) throw new HttpError(409, 'Für dieses Dokument liegt keine offene Analyse vor');
    return JSON.parse(row.analysis) as NormalizedExtraction;
  };
  const saveResearch = (id: string, research: ResearchData | undefined) => {
    // Re-read: the analysis may have been applied, dismissed or redone while the research was running.
    const row = attachmentRow(id);
    if (row.analysis_status !== 'done' || !row.analysis) return;
    const a = JSON.parse(row.analysis) as NormalizedExtraction;
    if (research) a.research = research;
    else delete a.research;
    db.prepare('UPDATE attachments SET analysis = ? WHERE id = ?').run(JSON.stringify(a), id);
  };

  app.get<{ Params: { id: string } }>('/api/attachments/:id/research', async (req) => {
    const user = requireUser(req);
    const row = attachmentRow(req.params.id);
    requireTripRole(db, row.trip_id, user.id, 'viewer');
    return { research: readAnalysis(row).research ?? null };
  });

  app.post<{ Params: { id: string } }>('/api/attachments/:id/research', async (req, reply) => {
    const user = requireUser(req);
    const row = attachmentRow(req.params.id);
    requireTripRole(db, row.trip_id, user.id, 'editor');
    const extractor = ai.current();
    if (!extractor?.research) throw new HttpError(409, 'Die Recherche ist nicht eingerichtet. Keine KI eingerichtet (Einstellungen → KI und Dokumente).');
    const analysis = readAnalysis(row);
    if (analysis.research?.status === 'pending') throw new HttpError(409, 'Die Recherche läuft bereits.');
    const { mode, url } = researchStartInput.parse(req.body ?? {});
    const startedAt = nowIso();
    saveResearch(row.id, { status: 'pending', startedAt, suggestions: [], mode, url });
    const context = contextFor(row.trip_id);
    const { research } = extractor;
    void (async () => {
      try {
        const out = await research.call(extractor, { analysis: { ...analysis, research: undefined }, context, mode, url });
        saveResearch(row.id, {
          status: 'done', startedAt, finishedAt: nowIso(), summary: out.summary, searches: out.searches, model: extractor.model, mode, url, diagnostics: out.diagnostics,
          suggestions: out.suggestions.map((s) => ({ ...s, id: newId() })),
        });
      } catch (err) {
        app.log.warn({ err }, 'Recherche fehlgeschlagen');
        saveResearch(row.id, { status: 'failed', startedAt, finishedAt: nowIso(), error: describeAiError(err), suggestions: [], mode, url });
      }
    })();
    return reply.status(202).send({ research: { status: 'pending', startedAt, suggestions: [], mode, url } });
  });

  app.post<{ Params: { id: string } }>('/api/attachments/:id/research/accept', async (req) => {
    const user = requireUser(req);
    const row = attachmentRow(req.params.id);
    requireTripRole(db, row.trip_id, user.id, 'editor');
    const { ids } = z.object({ ids: z.array(z.string()).min(1).max(100) }).parse(req.body);
    const analysis = readAnalysis(row);
    const n = acceptSuggestions(analysis, ids);
    if (n === 0) throw new HttpError(400, 'Es wurde nichts zum Übernehmen ausgewählt');
    db.prepare('UPDATE attachments SET analysis = ? WHERE id = ?').run(JSON.stringify(analysis), row.id);
    return { accepted: n };
  });

  app.post<{ Params: { id: string } }>('/api/attachments/:id/research/dismiss', async (req) => {
    const user = requireUser(req);
    const row = attachmentRow(req.params.id);
    requireTripRole(db, row.trip_id, user.id, 'editor');
    readAnalysis(row);
    saveResearch(row.id, undefined);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/attachments/:id/dismiss', async (req) => {
    const user = requireUser(req);
    const row = attachmentRow(req.params.id);
    requireTripRole(db, row.trip_id, user.id, 'editor');
    setStatus(req.params.id, 'dismissed');
    for (const m of groupMembers(req.params.id, row.trip_id)) db.prepare("UPDATE attachments SET analysis_status = 'dismissed', analysis = NULL WHERE id = ?").run(m.id);
    return view(req.params.id);
  });

  // ----- apply -----
  app.post<{ Params: { id: string } }>('/api/attachments/:id/apply', async (req) => {
    const user = requireUser(req);
    const row = attachmentRow(req.params.id);
    requireTripRole(db, row.trip_id, user.id, 'editor');
    const result = applyAnalysis(db, req.params.id, applyInput.parse(req.body));
    return { ...result, attachment: view(req.params.id) };
  });

  /** Takes back proposals that were applied automatically (1.5.0): the new entries go, the proposals wait for review again. */
  app.post<{ Params: { id: string } }>('/api/attachments/:id/undo-auto', async (req) => {
    const user = requireUser(req);
    const row = attachmentRow(req.params.id);
    requireTripRole(db, row.trip_id, user.id, 'editor');
    const result = undoAutoApply(db, req.params.id);
    return { ...result, attachment: view(req.params.id) };
  });
}
