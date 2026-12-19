/**
 * Home Assistant (1.7.0): every 5 minutes Reisebuch posts its state to a webhook of Home Assistant. Nothing comes back,
 * and neither side needs a key of the other (the webhook id is the shared secret, kept in meta, never shown in full).
 *
 * The message is a heartbeat at the same time: Home Assistant can alert when it stops ("Reisebuch antwortet nicht").
 * Content: away (a trip is running), the current or next trip of the chosen person (title, departure = first step,
 * return = end of the last step), whether the trip starts with the own car (parking first), Ollama reachable.
 * No booking numbers, prices, documents or names of people.
 */
import type { DB } from './db.ts';
import { loadCruises, loadItems, loadTrip, type Item } from './model.ts';
import { toInstant } from './timeline.ts';
import { VERSION } from './version.ts';

const META_KEY = 'ha_config';
const MIN = 60_000;
const DAY = 86_400_000;

export interface HaConfig {
  webhookUrl: string | null;
  /** Whose trips count (the admin who set it up) */
  userId: string | null;
  lastAt: string | null;
  lastOk: boolean | null;
  lastError: string | null;
}

export function readHaConfig(db: DB): HaConfig {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(META_KEY) as { value: string } | undefined;
  const empty: HaConfig = { webhookUrl: null, userId: null, lastAt: null, lastOk: null, lastError: null };
  try {
    return { ...empty, ...(row ? JSON.parse(row.value) : {}) };
  } catch {
    return empty;
  }
}

export function writeHaConfig(db: DB, v: HaConfig): void {
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(META_KEY, JSON.stringify(v));
}

/** "http://192.168.1.5:8123/api/webhook/abc…" → "http://192.168.1.5:8123/api/webhook/…c123" for display. */
export function webhookHint(url: string | null): string | null {
  if (!url) return null;
  const m = url.match(/^(.*\/api\/webhook\/)(.+)$/);
  return m ? `${m[1]}…${m[2]!.slice(-4)}` : '…';
}

export interface HaTrip {
  title: string;
  /** ISO instants */
  departureAt: string;
  returnAt: string;
  /** The first step is parking: they drive with the own car (for charging the car before). */
  byCar: boolean;
}

export interface HaState {
  source: 'reisebuch';
  version: string;
  sentAt: string;
  away: boolean;
  /** Current trip, else the next one within 60 days */
  trip: HaTrip | null;
  /** Minutes until departure (negative while away), null without trip */
  minutesToDeparture: number | null;
  ollama: 'ok' | 'down' | null;
}

const hasTime = (s: string) => /T\d{2}:\d{2}/.test(s);

/** Start and end instant of a trip from its entries and cruise days (date-only start = 00:00, end = 23:59). */
function span(items: Item[], cruiseDates: string[], tz: string, tripStart: string | null, tripEnd: string | null): { from: number; until: number; first: Item | null } | null {
  const starts: { at: number; item: Item | null }[] = [];
  const ends: number[] = [];
  for (const i of items) {
    if (i.type === 'note' || i.type === 'expense') continue;
    const z = i.startTz ?? tz;
    starts.push({ at: toInstant(hasTime(i.startLocal) ? i.startLocal : `${i.startLocal.slice(0, 10)}T00:00`, z), item: i });
    const end = i.endLocal ?? i.startLocal;
    ends.push(toInstant(hasTime(end) ? end : `${end.slice(0, 10)}T23:59`, i.endTz ?? z));
  }
  for (const d of cruiseDates) {
    starts.push({ at: toInstant(`${d}T00:00`, tz), item: null });
    ends.push(toInstant(`${d}T23:59`, tz));
  }
  if (tripStart) starts.push({ at: toInstant(`${tripStart}T00:00`, tz), item: null });
  if (tripEnd) ends.push(toInstant(`${tripEnd}T23:59`, tz));
  if (!starts.length || !ends.length) return null;
  starts.sort((a, b) => a.at - b.at);
  // The first real step (an entry with a time) decides departure; a bare trip date only counts without entries.
  const firstTimed = starts.find((s) => s.item && hasTime(s.item.startLocal));
  const first = firstTimed ?? starts[0]!;
  return { from: first.at, until: Math.max(...ends), first: first.item };
}

/** The state that goes to Home Assistant, for the trips of one person (not archived). */
export function haState(db: DB, userId: string | null, defaultTz: string, now = Date.now(), ollama: 'ok' | 'down' | null = null): HaState {
  let best: { trip: HaTrip; from: number; until: number } | null = null;
  if (userId) {
    const rows = db.prepare('SELECT trip_id FROM trip_members WHERE user_id = ? AND archived_at IS NULL').all(userId) as { trip_id: string }[];
    for (const { trip_id: tripId } of rows) {
      const trip = loadTrip(db, tripId);
      const items = loadItems(db, tripId);
      const s = span(items, loadCruises(db, tripId).flatMap((c) => c.days.map((d) => d.date)), defaultTz, trip.startDate ?? null, trip.endDate ?? null);
      if (!s || s.until < now || s.from > now + 60 * DAY) continue;
      const cand = { trip: { title: trip.title, departureAt: new Date(s.from).toISOString(), returnAt: new Date(s.until).toISOString(), byCar: s.first?.type === 'parking' }, from: s.from, until: s.until };
      const running = (x: { from: number; until: number }) => x.from <= now && now <= x.until;
      // A running trip wins; otherwise the one that starts first.
      if (!best || (running(cand) && !running(best)) || (running(cand) === running(best) && cand.from < best.from)) best = cand;
    }
  }
  return {
    source: 'reisebuch',
    version: VERSION,
    sentAt: new Date(now).toISOString(),
    away: !!best && best.from <= now && now <= best.until,
    trip: best?.trip ?? null,
    minutesToDeparture: best ? Math.round((best.from - now) / MIN) : null,
    ollama,
  };
}

/** Posts the state. Saves the result in the config (shown in the settings and the system status). */
export async function sendHaState(db: DB, defaultTz: string, fetchFn: typeof fetch, ollama: 'ok' | 'down' | null, now = Date.now()): Promise<{ ok: boolean; error: string | null }> {
  const cfg = readHaConfig(db);
  if (!cfg.webhookUrl) return { ok: false, error: 'Nicht eingerichtet.' };
  const state = haState(db, cfg.userId, defaultTz, now, ollama);
  let error: string | null = null;
  try {
    const res = await fetchFn(cfg.webhookUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(state), signal: AbortSignal.timeout(10_000) });
    if (!res.ok) error = `Home Assistant antwortet mit ${res.status}.`;
  } catch (err) {
    error = `Home Assistant nicht erreichbar (${(err as Error).message}).`;
  }
  writeHaConfig(db, { ...readHaConfig(db), lastAt: new Date(now).toISOString(), lastOk: !error, lastError: error });
  return { ok: !error, error };
}
