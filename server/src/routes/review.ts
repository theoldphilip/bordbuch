/**
 * AI review of a whole trip. Read-only: the result is a list of findings, nothing in the trip is changed.
 * It runs in the background (a long answer would run into proxy time-outs) and is stored per trip.
 */
import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../app.ts';
import { describeAiError } from '../ai/anthropic.ts';
import { cleanReview, tripOutline, type ReviewData } from '../ai/review.ts';
import { requireTripRole, requireUser } from '../auth.ts';
import { loadCruises, loadItems, loadTrip } from '../model.ts';
import { buildTimeline } from '../timeline.ts';
import { HttpError, nowIso } from '../util.ts';
import { readSettings } from '../settings.ts';
import type { DB } from '../db.ts';
import type { AppConfig } from '../config.ts';
import type { Extractor } from '../ai/types.ts';
import type { ReviewFinding } from '../ai/review.ts';
import { deliverToUser, type Senders } from '../push.ts';
import { toInstant } from '../timeline.ts';
import { tripSpan } from '../extras.ts';

type Row = Record<string, any>;

export const readReview = (db: DB, tripId: string): ReviewData | null => {
  const row = db.prepare('SELECT data FROM trip_reviews WHERE trip_id = ?').get(tripId) as Row | undefined;
  return row ? (JSON.parse(row.data) as ReviewData) : null;
};

const saveReview = (db: DB, tripId: string, data: ReviewData) =>
  db.prepare('INSERT INTO trip_reviews (trip_id, data) VALUES (?, ?) ON CONFLICT(trip_id) DO UPDATE SET data = excluded.data').run(tripId, JSON.stringify(data));

/**
 * Starts a review of the trip and stores "pending" at once. The returned promise ends when the result (or the error) is stored;
 * it never rejects. null when there is nothing to review. Used by the button and by the automatic review before the trip.
 */
export function startReview(
  db: DB,
  config: AppConfig,
  extractor: Extractor & { review: NonNullable<Extractor['review']> },
  tripId: string,
  pace: ReturnType<typeof readSettings>['pace'],
  opts: { auto?: boolean; log?: (err: unknown) => void } = {},
): { pending: ReviewData; done: Promise<ReviewData> } | null {
  const trip = loadTrip(db, tripId);
  const cruises = loadCruises(db, tripId);
  const items = loadItems(db, tripId);
  if (items.length === 0 && cruises.length === 0) return null;
  const warnings = buildTimeline(cruises, items, config.defaultTz, pace).warnings;
  const startedAt = nowIso();
  const auto = opts.auto ? { auto: true } : {};
  const pending: ReviewData = { status: 'pending', startedAt, findings: [], basedOn: trip.updatedAt, ...auto };
  saveReview(db, tripId, pending);
  const input = { outline: tripOutline(cruises, items, warnings), kind: trip.kind, today: new Date().toISOString().slice(0, 10), tripTitle: trip.title };
  const itemIds = new Set(items.map((i) => i.id));
  const dayIds = new Set(cruises.flatMap((c) => c.days.map((d) => d.id)));
  const exists = () => !!db.prepare('SELECT 1 FROM trips WHERE id = ?').get(tripId);
  const done = (async (): Promise<ReviewData> => {
    let data: ReviewData;
    try {
      const out = cleanReview(await extractor.review.call(extractor, input), itemIds, dayIds);
      data = { status: 'done', startedAt, finishedAt: nowIso(), summary: out.summary, findings: out.findings, model: extractor.model, basedOn: trip.updatedAt, ...auto };
    } catch (err) {
      opts.log?.(err);
      data = { status: 'failed', startedAt, finishedAt: nowIso(), error: describeAiError(err), findings: [], basedOn: trip.updatedAt, ...auto };
    }
    // The trip may have been deleted while the model was thinking.
    if (exists()) saveReview(db, tripId, data);
    return data;
  })();
  return { pending, done };
}

/** Same finding in two runs: same severity and the same title apart from case, spaces and punctuation. */
const findingKey = (f: ReviewFinding) => `${f.severity}:${f.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')}`;

/** Errors and warnings of `next` that were not in `previous` (hints never count). */
export function newFindings(previous: ReviewFinding[], next: ReviewFinding[]): ReviewFinding[] {
  const known = new Set(previous.map(findingKey));
  return next.filter((f) => f.severity !== 'hint' && !known.has(findingKey(f)));
}

/**
 * Automatic review 7 days and 1 day before the trip, at 08:00 (an hour before "Bereit für die Reise?", which then includes it). Owners
 * and editors with notifications and "autoReview" on hear only about new errors and warnings compared with the last finished review.
 * Once per trip and stage; skipped when every member archived the trip, a review is running or no AI can review.
 * Returns the promises of the started reviews (tests wait for them; the scheduler does not).
 */
export function runAutoReviewTick(
  { db, config, extractor, senders, log }: { db: DB; config: AppConfig; extractor: Extractor | null; senders: Senders; log?: (err: unknown) => void },
  now = Date.now(),
): Promise<number>[] {
  if (!extractor?.review) return [];
  const reviewer = extractor as Extractor & { review: NonNullable<Extractor['review']> };
  const runs: Promise<number>[] = [];
  for (const { id: tripId } of db.prepare('SELECT id FROM trips').all() as { id: string }[]) {
    const { start } = tripSpan(db, tripId);
    if (!start) continue;
    for (const days of [7, 1]) {
      const day = new Date(Date.parse(`${start}T12:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
      const fire = toInstant(`${day}T08:00`, config.defaultTz);
      if (now < fire || now > fire + 5 * 60_000) continue;
      const members = db.prepare("SELECT user_id, role, archived_at FROM trip_members WHERE trip_id = ?").all(tripId) as { user_id: string; role: string; archived_at: string | null }[];
      const active = members.filter((m) => !m.archived_at);
      if (!active.length) continue;
      const owner = members.find((m) => m.role === 'owner') ?? members[0]!;
      const fresh = db.prepare('INSERT OR IGNORE INTO push_log (user_id, key, sent_at) VALUES (?, ?, ?)').run(owner.user_id, `autoreview:${tripId}:${days}`, new Date(now).toISOString());
      if (Number(fresh.changes) === 0) continue;
      const previous = readReview(db, tripId);
      if (previous?.status === 'pending') continue;
      const started = startReview(db, config, reviewer, tripId, readSettings(db, owner.user_id).pace, { auto: true, log });
      if (!started) continue;
      runs.push(
        started.done.then(async (result) => {
          if (result.status !== 'done') return 0;
          const fresh = newFindings(previous?.status === 'done' ? previous.findings : [], result.findings);
          if (!fresh.length) return 0;
          const trip = loadTrip(db, tripId);
          let sent = 0;
          for (const m of active) {
            if (m.role === 'viewer') continue;
            const settings = readSettings(db, m.user_id);
            if (!settings.notifications.enabled || !settings.notifications.autoReview) continue;
            await deliverToUser(db, senders, m.user_id, {
              title: `🔍 ${trip.title}: ${fresh.length === 1 ? 'neuer Hinweis' : `${fresh.length} neue Hinweise`} der KI-Prüfung`,
              body: fresh.slice(0, 3).map((f) => f.title).join(' · '),
              url: `/trips/${tripId}`,
              tag: `review:${tripId}`,
            });
            sent++;
          }
          return sent;
        }),
      );
    }
  }
  return runs;
}

export function registerReviewRoutes(app: FastifyInstance, { db, config, ai }: Ctx) {
  // A restart can interrupt a running review; don't leave it "pending" forever.
  for (const r of db.prepare(`SELECT trip_id, data FROM trip_reviews WHERE data LIKE '%"status":"pending"%'`).all() as Row[]) {
    const d = JSON.parse(r.data) as ReviewData;
    if (d.status === 'pending') db.prepare('UPDATE trip_reviews SET data = ? WHERE trip_id = ?').run(JSON.stringify({ ...d, status: 'failed', error: 'Die Prüfung wurde unterbrochen. Bitte erneut starten.', finishedAt: nowIso() }), r.trip_id);
  }

  app.get<{ Params: { tripId: string } }>('/api/trips/:tripId/review', async (req) => {
    const user = requireUser(req);
    requireTripRole(db, req.params.tripId, user.id, 'viewer');
    const review = readReview(db, req.params.tripId);
    const trip = loadTrip(db, req.params.tripId);
    return { review, stale: !!review && review.status === 'done' && review.basedOn !== trip.updatedAt };
  });

  app.post<{ Params: { tripId: string } }>('/api/trips/:tripId/review', async (req, reply) => {
    const user = requireUser(req);
    const { tripId } = req.params;
    requireTripRole(db, tripId, user.id, 'editor');
    const extractor = ai.current();
    if (!extractor?.review) throw new HttpError(409, 'Die KI-Prüfung ist nicht eingerichtet. Keine KI eingerichtet (Einstellungen → KI und Dokumente).');
    if (readReview(db, tripId)?.status === 'pending') throw new HttpError(409, 'Die Prüfung läuft bereits.');
    const started = startReview(db, config, extractor as Extractor & { review: NonNullable<Extractor['review']> }, tripId, readSettings(db, user.id).pace, {
      log: (err) => app.log.warn({ err }, 'Reise-Prüfung fehlgeschlagen'),
    });
    if (!started) throw new HttpError(400, 'Es gibt noch nichts zu prüfen. Lege zuerst Einträge oder die Kreuzfahrt an.');
    return reply.status(202).send({ review: started.pending, stale: false });
  });
}
