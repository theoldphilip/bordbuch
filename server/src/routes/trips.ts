import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../app.ts';
import { requireTripRole, requireUser } from '../auth.ts';
import { claimsOf, setClaimStatus } from '../claims.ts';
import { computeCosts } from '../costs.ts';
import { convertCosts, currentFx } from '../fx.ts';
import { tx } from '../db.ts';
import { unlinkAttachmentFiles } from '../files.ts';
import { loadCruises, loadItems, loadMembers, loadTrip, loadTripDetail, touchTrip, tripFromRow } from '../model.ts';
import { memberInput, tripInput } from '../schemas.ts';
import { buildTimeline, warningKey } from '../timeline.ts';
import { tripSpan } from '../extras.ts';
import { HttpError, newId, nowIso } from '../util.ts';
import { readSettings } from '../settings.ts';

type P = { Params: { tripId: string } };
type PM = { Params: { tripId: string; userId: string } };

export function registerTripRoutes(app: FastifyInstance, { db, config, uploadDir, fxFetch }: Ctx) {
  /** All trips the user is a member of, with dates derived from contents when not set. */
  app.get('/api/trips', async (req) => {
    const user = requireUser(req);
    const rows = db
      .prepare(
        `WITH spans AS (
           SELECT trip_id, substr(start_local, 1, 10) AS s, substr(coalesce(end_local, start_local), 1, 10) AS e FROM items
           UNION ALL
           SELECT c.trip_id, d.date, d.date FROM cruise_days d JOIN cruises c ON c.id = d.cruise_id
         )
         SELECT t.*, m.role, m.archived_at,
                (SELECT min(s) FROM spans WHERE spans.trip_id = t.id) AS auto_start,
                (SELECT max(e) FROM spans WHERE spans.trip_id = t.id) AS auto_end,
                (SELECT json_group_array(ship_name) FROM cruises WHERE trip_id = t.id) AS ships,
                (SELECT count(*) FROM trip_members WHERE trip_id = t.id) AS member_count
           FROM trips t JOIN trip_members m ON m.trip_id = t.id AND m.user_id = ?`,
      )
      .all(user.id) as Record<string, any>[];
    return rows
      .map((r) => ({
        ...tripFromRow(r),
        role: r.role,
        effectiveStartDate: r.start_date ?? r.auto_start ?? null,
        effectiveEndDate: r.end_date ?? r.auto_end ?? null,
        ships: JSON.parse(r.ships) as string[],
        memberCount: r.member_count,
        archived: !!r.archived_at,
        archivedAt: (r.archived_at as string | null) ?? null,
      }))
      .sort((a, b) => (a.effectiveStartDate ?? '9999').localeCompare(b.effectiveStartDate ?? '9999'));
  });

  /**
   * Archive for the calling member only (the others keep seeing the trip). Archived trips are left out of reminders,
   * the lock screen and the app's offline data; nothing is deleted. Body {tripIds} archives several at once.
   */
  const setArchived = (userId: string, tripIds: string[], archived: boolean) => {
    for (const id of tripIds) requireTripRole(db, id, userId, 'viewer');
    tx(db, () => {
      // Bringing back a trip that is over is a decision: the automatic archive leaves it alone from then on (auto_archived_at set).
      for (const id of tripIds) {
        if (archived) db.prepare('UPDATE trip_members SET archived_at = ? WHERE trip_id = ? AND user_id = ?').run(nowIso(), id, userId);
        else {
          const end = tripSpan(db, id).end;
          const over = !!end && end < new Intl.DateTimeFormat('en-CA', { timeZone: config.defaultTz }).format(new Date());
          db.prepare('UPDATE trip_members SET archived_at = NULL, auto_archived_at = CASE WHEN ? THEN coalesce(auto_archived_at, ?) ELSE auto_archived_at END WHERE trip_id = ? AND user_id = ?').run(over ? 1 : 0, nowIso(), id, userId);
        }
      }
    });
  };
  app.post('/api/trips/archive', async (req) => {
    const user = requireUser(req);
    const { tripIds, archived } = z.object({ tripIds: z.array(z.string()).min(1).max(200), archived: z.boolean().default(true) }).parse(req.body);
    setArchived(user.id, [...new Set(tripIds)], archived);
    return { ok: true };
  });
  app.put<P>('/api/trips/:tripId/archive', async (req) => {
    setArchived(requireUser(req).id, [req.params.tripId], true);
    return { archived: true };
  });
  app.delete<P>('/api/trips/:tripId/archive', async (req) => {
    setArchived(requireUser(req).id, [req.params.tripId], false);
    return { archived: false };
  });

  app.post('/api/trips', async (req, reply) => {
    const user = requireUser(req);
    const input = tripInput.parse(req.body);
    const id = newId();
    const now = nowIso();
    tx(db, () => {
      db.prepare(
        `INSERT INTO trips (id, title, kind, start_date, end_date, notes, color, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, input.title, input.kind, input.startDate, input.endDate, input.notes, input.color, user.id, now, now);
      db.prepare(`INSERT INTO trip_members (trip_id, user_id, role) VALUES (?, ?, 'owner')`).run(id, user.id);
    });
    return reply.status(201).send(loadTripDetail(db, id, 'owner'));
  });

  app.get<P>('/api/trips/:tripId', async (req) => {
    const user = requireUser(req);
    const role = requireTripRole(db, req.params.tripId, user.id, 'viewer');
    const m = db.prepare('SELECT archived_at FROM trip_members WHERE trip_id = ? AND user_id = ?').get(req.params.tripId, user.id) as { archived_at: string | null };
    return { ...loadTripDetail(db, req.params.tripId, role), archived: !!m.archived_at };
  });

  /** Cost overview (sums per currency and kind, paid/open, due dates, gaps). Read-only, for every member. */
  app.get<P>('/api/trips/:tripId/costs', async (req) => {
    const user = requireUser(req);
    requireTripRole(db, req.params.tripId, user.id, 'viewer');
    const items = loadItems(db, req.params.tripId);
    const costs = { ...computeCosts(items, loadCruises(db, req.params.tripId)), claims: claimsOf(db, items) };
    // Approximate total in the person's own currency (1.6.0), only when other currencies are in the trip.
    const { homeCurrency } = readSettings(db, user.id);
    if (!homeCurrency || !costs.currencies.some((c) => c.currency !== homeCurrency)) return { ...costs, converted: null };
    const fx = await currentFx(db, fxFetch);
    return { ...costs, converted: fx ? convertCosts(costs, homeCurrency, fx) : null, ...(fx ? {} : { convertError: 'Kurse der EZB nicht erreichbar.' }) };
  });

  /** Compensation after a late arrival (1.11.0): tick off, reopen or drop. */
  app.put<{ Params: { tripId: string; itemId: string } }>('/api/trips/:tripId/claims/:itemId', async (req) => {
    const user = requireUser(req);
    requireTripRole(db, req.params.tripId, user.id, 'editor');
    const { status } = z.object({ status: z.enum(['open', 'done', 'dismissed']) }).parse(req.body);
    const items = loadItems(db, req.params.tripId);
    if (!items.some((i) => i.id === req.params.itemId) || !setClaimStatus(db, req.params.itemId, status)) throw new HttpError(404, 'Keine Entschädigung zu diesem Eintrag.');
    return { claims: claimsOf(db, items) };
  });

  app.patch<P>('/api/trips/:tripId', async (req) => {
    const user = requireUser(req);
    const role = requireTripRole(db, req.params.tripId, user.id, 'editor');
    const current = loadTrip(db, req.params.tripId);
    const input = tripInput.parse({ ...current, ...(req.body as object) });
    db.prepare(
      'UPDATE trips SET title = ?, kind = ?, start_date = ?, end_date = ?, notes = ?, color = ?, updated_at = ? WHERE id = ?',
    ).run(input.title, input.kind, input.startDate, input.endDate, input.notes, input.color, nowIso(), req.params.tripId);
    return loadTripDetail(db, req.params.tripId, role);
  });

  app.delete<P>('/api/trips/:tripId', async (req, reply) => {
    const user = requireUser(req);
    requireTripRole(db, req.params.tripId, user.id, 'owner');
    unlinkAttachmentFiles(db, uploadDir, 'trip_id = ?', req.params.tripId);
    // Running lock-screen activities lose their trip but stay, so the next live-activity pass ends them on the phones.
    db.prepare("UPDATE live_activities SET trip_id = NULL WHERE trip_id = ? AND kind = 'update'").run(req.params.tripId);
    db.prepare('DELETE FROM trips WHERE id = ?').run(req.params.tripId);
    return reply.status(204).send();
  });

  /** Phase-structured timeline (Anreise, Kreuzfahrt, Abreise) plus buffer warnings. */
  app.get<P>('/api/trips/:tripId/timeline', async (req) => {
    const user = requireUser(req);
    requireTripRole(db, req.params.tripId, user.id, 'viewer');
    const trip = loadTrip(db, req.params.tripId);
    const { pace } = readSettings(db, user.id);
    const built = buildTimeline(loadCruises(db, trip.id), loadItems(db, trip.id), config.defaultTz, pace);
    const acks = new Map(
      (
        db
          .prepare('SELECT a.key, a.acked_at, u.display_name FROM warning_acks a LEFT JOIN users u ON u.id = a.user_id WHERE a.trip_id = ?')
          .all(trip.id) as { key: string; acked_at: string; display_name: string | null }[]
      ).map((r) => [r.key, { by: r.display_name, at: r.acked_at }] as const),
    );
    return {
      tripId: trip.id,
      updatedAt: trip.updatedAt,
      defaultTimezone: config.defaultTz,
      /** The caller's personal time need, when enabled. All recommended times in the warnings already include it. */
      pace: pace.enabled ? pace : null,
      ...built,
      /** Every hint carries its key and, when somebody acknowledged it, who and when. */
      warnings: built.warnings.map((w) => {
        const key = warningKey(w);
        return { ...w, key, ack: acks.get(key) ?? null };
      }),
    };
  });

  /**
   * Acknowledge a hint of the buffer check ("quittieren"). Shared by everyone on the trip, allowed for editors, also while the
   * trip is under way. It changes nothing in the plan, so the trip's change time and the AI review stay untouched.
   */
  const currentKeys = (tripId: string, userId: string): Set<string> => {
    const { pace } = readSettings(db, userId);
    return new Set(buildTimeline(loadCruises(db, tripId), loadItems(db, tripId), config.defaultTz, pace).warnings.map(warningKey));
  };

  app.put<{ Params: { tripId: string; key: string } }>('/api/trips/:tripId/warnings/:key/ack', async (req) => {
    const user = requireUser(req);
    requireTripRole(db, req.params.tripId, user.id, 'editor');
    if (!currentKeys(req.params.tripId, user.id).has(req.params.key)) throw new HttpError(404, 'Dieser Hinweis ist nicht mehr aktuell');
    db.prepare('INSERT INTO warning_acks (trip_id, key, user_id, acked_at) VALUES (?, ?, ?, ?) ON CONFLICT(trip_id, key) DO UPDATE SET user_id = excluded.user_id, acked_at = excluded.acked_at').run(
      req.params.tripId, req.params.key, user.id, nowIso(),
    );
    return { ok: true };
  });

  app.delete<{ Params: { tripId: string; key: string } }>('/api/trips/:tripId/warnings/:key/ack', async (req, reply) => {
    const user = requireUser(req);
    requireTripRole(db, req.params.tripId, user.id, 'editor');
    db.prepare('DELETE FROM warning_acks WHERE trip_id = ? AND key = ?').run(req.params.tripId, req.params.key);
    return reply.status(204).send();
  });

  // ----- sharing -----
  const ownerCount = (tripId: string) =>
    (db.prepare(`SELECT count(*) AS n FROM trip_members WHERE trip_id = ? AND role = 'owner'`).get(tripId) as {
      n: number;
    }).n;

  app.put<PM>('/api/trips/:tripId/members/:userId', async (req) => {
    const user = requireUser(req);
    const { tripId, userId } = req.params;
    requireTripRole(db, tripId, user.id, 'owner');
    const { role } = memberInput.parse(req.body);
    if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(userId)) throw new HttpError(404, 'Benutzer nicht gefunden');
    tx(db, () => {
      db.prepare(
        `INSERT INTO trip_members (trip_id, user_id, role) VALUES (?, ?, ?)
         ON CONFLICT (trip_id, user_id) DO UPDATE SET role = excluded.role`,
      ).run(tripId, userId, role);
      if (ownerCount(tripId) === 0) throw new HttpError(409, 'Eine Reise braucht mindestens einen Besitzer');
      touchTrip(db, tripId);
    });
    return loadMembers(db, tripId);
  });

  app.delete<PM>('/api/trips/:tripId/members/:userId', async (req) => {
    const user = requireUser(req);
    const { tripId, userId } = req.params;
    // Owners can remove anyone; everyone can leave a trip themselves.
    requireTripRole(db, tripId, user.id, userId === user.id ? 'viewer' : 'owner');
    tx(db, () => {
      db.prepare('DELETE FROM trip_members WHERE trip_id = ? AND user_id = ?').run(tripId, userId);
      if (ownerCount(tripId) === 0) throw new HttpError(409, 'Eine Reise braucht mindestens einen Besitzer');
      touchTrip(db, tripId);
    });
    return loadMembers(db, tripId);
  });
}
