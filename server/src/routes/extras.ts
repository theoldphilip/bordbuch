/**
 * Ready-for-the-trip check, cost interview, search, copy as template, statistics, emergency page and printable review.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../app.ts';
import type { DB } from '../db.ts';
import type { Senders } from '../push.ts';
import { deliverToUser } from '../push.ts';
import { requireTripRole, requireUser } from '../auth.ts';
import { tx } from '../db.ts';
import { costInterview, copyTrip, emergencyInfo, readiness, readinessWorth, reportHtml, search, statistics, tripSpan } from '../extras.ts';
import { loadCruises, loadItems, loadTrip } from '../model.ts';
import { readSettings } from '../settings.ts';
import { toInstant } from '../timeline.ts';
import { dateOnly } from '../schemas.ts';

const todayIn = (tz: string, now = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));

export function registerExtraRoutes(app: FastifyInstance, { db, config, ai }: Ctx) {
  app.get<{ Params: { tripId: string } }>('/api/trips/:tripId/readiness', async (req) => {
    const user = requireUser(req);
    requireTripRole(db, req.params.tripId, user.id, 'viewer');
    const settings = readSettings(db, user.id);
    return readiness(db, req.params.tripId, {
      defaultTz: config.defaultTz, pace: settings.pace, today: todayIn(config.defaultTz), aiReview: typeof ai.current()?.review === 'function',
      entry: { nationality: settings.nationality, available: typeof ai.current()?.entryCheck === 'function' },
      passportExpiry: settings.passportExpiry,
    });
  });

  app.get<{ Params: { tripId: string } }>('/api/trips/:tripId/costs/interview', async (req) => {
    const user = requireUser(req);
    requireTripRole(db, req.params.tripId, user.id, 'viewer');
    return { questions: costInterview(loadItems(db, req.params.tripId), loadCruises(db, req.params.tripId)) };
  });

  app.get<{ Querystring: { q?: string } }>('/api/search', async (req) => {
    const user = requireUser(req);
    return { hits: search(db, user.id, String(req.query.q ?? '')) };
  });

  app.post<{ Params: { tripId: string } }>('/api/trips/:tripId/copy', async (req, reply) => {
    const user = requireUser(req);
    requireTripRole(db, req.params.tripId, user.id, 'viewer');
    const input = z.object({ title: z.string().trim().min(1).max(200), startDate: dateOnly, packing: z.boolean().default(true) }).parse(req.body);
    let id = '';
    tx(db, () => {
      id = copyTrip(db, req.params.tripId, user.id, input);
    });
    return reply.status(201).send({ tripId: id, trip: loadTrip(db, id) });
  });

  app.get('/api/stats', async (req) => statistics(db, requireUser(req).id));

  app.get<{ Params: { tripId: string } }>('/api/trips/:tripId/emergency', async (req) => {
    const user = requireUser(req);
    requireTripRole(db, req.params.tripId, user.id, 'viewer');
    return emergencyInfo(db, req.params.tripId);
  });

  /** Printable review of the trip as a complete HTML page (print it or save it as PDF). */
  app.get<{ Params: { tripId: string } }>('/api/trips/:tripId/report', async (req, reply) => {
    const user = requireUser(req);
    requireTripRole(db, req.params.tripId, user.id, 'viewer');
    return reply.type('text/html; charset=utf-8').header('Cache-Control', 'no-store').send(reportHtml(db, req.params.tripId, config.defaultTz));
  });
}

/**
 * Trips that are over (last day before today in the default time zone) go to the archive of every member who has
 * `autoArchive` on. Only once per member: who brings a trip back keeps it (auto_archived_at stays set). Returns the count.
 */
export function runAutoArchiveTick({ db, defaultTz }: { db: DB; defaultTz: string }, now = Date.now()): number {
  const today = todayIn(defaultTz, now);
  const rows = db.prepare('SELECT trip_id, user_id FROM trip_members WHERE archived_at IS NULL AND auto_archived_at IS NULL').all() as { trip_id: string; user_id: string }[];
  const ends = new Map<string, string | null>();
  let count = 0;
  for (const { trip_id: tripId, user_id: userId } of rows) {
    if (!ends.has(tripId)) ends.set(tripId, tripSpan(db, tripId).end);
    const end = ends.get(tripId);
    if (!end || end >= today) continue;
    if (!readSettings(db, userId).autoArchive) continue;
    const at = new Date(now).toISOString();
    db.prepare('UPDATE trip_members SET archived_at = ?, auto_archived_at = ? WHERE trip_id = ? AND user_id = ?').run(at, at, tripId, userId);
    count++;
  }
  return count;
}

/**
 * 7 days and 1 day before a trip (09:00 in the default time zone): members get "3 Punkte offen vor der Reise", only when
 * something needs attention (errors or warnings of the check). Once per trip, member and stage.
 */
export async function runReadinessTick({ db, defaultTz, senders, aiReview }: { db: DB; defaultTz: string; senders: Senders; aiReview: boolean }, now = Date.now()): Promise<number> {
  const today = todayIn(defaultTz, now);
  let sent = 0;
  for (const { id: tripId } of db.prepare('SELECT id FROM trips').all() as { id: string }[]) {
    const { start } = tripSpan(db, tripId);
    if (!start) continue;
    for (const days of [7, 1]) {
      const fire = toInstant(`${new Date(Date.parse(`${start}T12:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10)}T09:00`, defaultTz);
      if (now < fire || now > fire + 5 * 60_000) continue;
      const members = db.prepare('SELECT user_id FROM trip_members WHERE trip_id = ? AND archived_at IS NULL').all(tripId) as { user_id: string }[];
      for (const { user_id: userId } of members) {
        const settings = readSettings(db, userId);
        if (!settings.notifications.enabled || !settings.notifications.readiness) continue;
        const points = readinessWorth(readiness(db, tripId, { defaultTz, pace: settings.pace, today, aiReview, passportExpiry: settings.passportExpiry }).points);
        if (!points.length) continue;
        const fresh = db.prepare('INSERT OR IGNORE INTO push_log (user_id, key, sent_at) VALUES (?, ?, ?)').run(userId, `ready:${tripId}:${days}`, new Date(now).toISOString());
        if (Number(fresh.changes) === 0) continue;
        const trip = loadTrip(db, tripId);
        await deliverToUser(db, senders, userId, {
          title: `🧳 ${trip.title}: ${days === 1 ? 'morgen geht es los' : 'in einer Woche geht es los'}`,
          body: `${points.length} ${points.length === 1 ? 'Punkt ist' : 'Punkte sind'} noch offen: ${points.map((p) => p.title).join(', ')}.`,
          url: `/trips/${tripId}`,
          tag: `ready:${tripId}`,
        });
        sent++;
      }
    }
  }
  return sent;
}
