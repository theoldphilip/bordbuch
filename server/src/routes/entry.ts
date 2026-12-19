/**
 * Entry requirements checklist (1.6.0): per trip and nationality, made by the AI with web search, stored like the trip review and
 * shown in "Bereit für die Reise?". Runs in the background; only reads the trip.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../app.ts';
import type { DB } from '../db.ts';
import { describeAiError } from '../ai/anthropic.ts';
import type { EntryPoint } from '../ai/entry.ts';
import { requireTripRole, requireUser } from '../auth.ts';
import { tripSpan } from '../extras.ts';
import { loadCruises, loadItems, loadTrip } from '../model.ts';
import { readSettings } from '../settings.ts';
import { HttpError, nowIso } from '../util.ts';

type Row = Record<string, any>;

export interface EntryData {
  status: 'pending' | 'done' | 'failed';
  nationality: string;
  startedAt: string;
  finishedAt?: string;
  error?: string;
  summary?: string;
  points: EntryPoint[];
  model?: string;
  /** The places the check was made for; a different list later = outdated. */
  placesKey: string;
}

const TRAVEL = new Set(['flight', 'train', 'bus', 'ferry']);

/** Places of the trip for the entry check: ports with country, stations, hotels, departure and arrival of flights and trains. Nothing personal. */
export function entryPlaces(db: DB, tripId: string): string[] {
  const out: string[] = [];
  for (const c of loadCruises(db, tripId)) {
    for (const d of c.days) {
      if (d.kind === 'sea' || !d.portName) continue;
      out.push(`${d.date} ${[d.portName, d.country].filter(Boolean).join(', ')} (${d.kind === 'port' ? 'Hafen mit Landgang' : d.kind === 'embarkation' ? 'Einschiffung' : 'Ausschiffung'})`);
    }
  }
  for (const i of loadItems(db, tripId)) {
    const date = i.startLocal.slice(0, 10);
    const d = i.details as Record<string, unknown>;
    if (TRAVEL.has(i.type) && (d.from || d.to)) out.push(`${date} ${i.type === 'flight' ? 'Flug' : 'Fahrt'} ${String(d.from ?? '?')} → ${String(d.to ?? '?')}`);
    else if (i.type === 'hotel' || i.type === 'stop') out.push(`${date} ${[i.title, i.location].filter(Boolean).join(', ')} (${i.type === 'hotel' ? 'Unterkunft' : 'Station'})`);
  }
  return [...new Set(out)].sort().slice(0, 40);
}

export function readEntry(db: DB, tripId: string, nationality: string): EntryData | null {
  const row = db.prepare('SELECT data FROM entry_checks WHERE trip_id = ? AND nationality = ?').get(tripId, nationality.toLowerCase()) as Row | undefined;
  return row ? (JSON.parse(row.data) as EntryData) : null;
}

const saveEntry = (db: DB, tripId: string, data: EntryData) =>
  db
    .prepare('INSERT INTO entry_checks (trip_id, nationality, data) VALUES (?, ?, ?) ON CONFLICT(trip_id, nationality) DO UPDATE SET data = excluded.data')
    .run(tripId, data.nationality.toLowerCase(), JSON.stringify(data));

export const entryStale = (db: DB, tripId: string, data: EntryData | null) => !!data && data.status === 'done' && data.placesKey !== entryPlaces(db, tripId).join('|');

const nationalityInput = z.object({ nationality: z.string().trim().min(2).max(60).nullish() });

export function registerEntryRoutes(app: FastifyInstance, { db, ai }: Ctx) {
  for (const r of db.prepare(`SELECT trip_id, nationality, data FROM entry_checks WHERE data LIKE '%"status":"pending"%'`).all() as Row[]) {
    const d = JSON.parse(r.data) as EntryData;
    if (d.status === 'pending') saveEntry(db, r.trip_id, { ...d, status: 'failed', error: 'Die Prüfung wurde unterbrochen. Bitte erneut starten.', finishedAt: nowIso() });
  }

  const nationalityOf = (userId: string, given?: string | null) => given?.trim() || readSettings(db, userId).nationality;

  app.get<{ Params: { tripId: string }; Querystring: { nationality?: string } }>('/api/trips/:tripId/entry', async (req) => {
    const user = requireUser(req);
    requireTripRole(db, req.params.tripId, user.id, 'viewer');
    const nationality = nationalityOf(user.id, req.query.nationality);
    const check = nationality ? readEntry(db, req.params.tripId, nationality) : null;
    return { nationality, check, stale: entryStale(db, req.params.tripId, check), available: typeof ai.current()?.entryCheck === 'function' };
  });

  app.post<{ Params: { tripId: string } }>('/api/trips/:tripId/entry', async (req, reply) => {
    const user = requireUser(req);
    const { tripId } = req.params;
    requireTripRole(db, tripId, user.id, 'viewer');
    const nationality = nationalityOf(user.id, nationalityInput.parse(req.body ?? {}).nationality);
    if (!nationality) throw new HttpError(400, 'Bitte zuerst die Staatsangehörigkeit angeben.');
    const extractor = ai.current();
    if (!extractor?.entryCheck) throw new HttpError(409, 'Für die Einreise-Prüfung braucht es eine KI mit Websuche (Claude, ChatGPT oder Gemini).');
    if (readEntry(db, tripId, nationality)?.status === 'pending') throw new HttpError(409, 'Die Prüfung läuft bereits.');
    const places = entryPlaces(db, tripId);
    if (places.length === 0) throw new HttpError(400, 'Die Reise hat noch keine Orte (Häfen, Stationen, Hotels oder Flüge mit Von/Nach).');
    const trip = loadTrip(db, tripId);
    const { start, end } = tripSpan(db, tripId);
    const startedAt = nowIso();
    const pending: EntryData = { status: 'pending', nationality, startedAt, points: [], placesKey: places.join('|') };
    saveEntry(db, tripId, pending);
    const { entryCheck } = extractor;
    void (async () => {
      let data: EntryData;
      try {
        const out = await entryCheck.call(extractor, { today: new Date().toISOString().slice(0, 10), nationality, tripTitle: trip.title, kind: trip.kind, start, end, places });
        data = { ...pending, status: 'done', finishedAt: nowIso(), summary: out.summary, points: out.points, model: extractor.model };
      } catch (err) {
        app.log.warn({ err }, 'Einreise-Prüfung fehlgeschlagen');
        data = { ...pending, status: 'failed', finishedAt: nowIso(), error: describeAiError(err) };
      }
      if (db.prepare('SELECT 1 FROM trips WHERE id = ?').get(tripId)) saveEntry(db, tripId, data);
    })();
    return reply.status(202).send({ nationality, check: pending, stale: false, available: true });
  });
}
