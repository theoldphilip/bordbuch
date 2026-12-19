/**
 * Live train status: delay, platform and cancellation of one train at its departure station.
 *
 * Two sources, chosen by the station:
 * - Deutsche Bahn "Timetables" API (DB API Marketplace, free plan, Client-ID + API key set by the admin): stations with
 *   an EVA number starting with 80 (Germany). /plan gives the planned stop, /fchg the changes (times, platform, cancelled).
 * - transport.opendata.ch (SBB data, no key): Swiss stations (ids starting with 85).
 *
 * From 3 h before departure until 30 min after it the server asks at sensible intervals. A new platform goes into the
 * entry like a manual edit (members get the usual place-change notification); delays of 5 minutes or more and
 * cancellations are sent as notifications. Planned times in the entry stay as they are.
 */
import type { DB } from './db.ts';
import { itemFromRow, touchTrip, type Item } from './model.ts';
import { placeChanges } from './place.ts';
import { deliverToUser, type Senders } from './push.ts';
import { announcePlaceChange } from './routes/items.ts';
import { readSettings } from './settings.ts';
import { toInstant } from './timeline.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;

export type FetchFn = typeof fetch;
export type TrainProvider = 'db' | 'sbb';

export interface TrainLive {
  provider: TrainProvider;
  /** Station as the source names it */
  station: string | null;
  /** Local times "YYYY-MM-DDTHH:MM" at the station */
  depScheduled: string | null;
  depRevised: string | null;
  delayMinutes: number | null;
  cancelled: boolean;
  platform: string | null;
  platformPlanned: string | null;
  /** Short messages of the source (DB: delay reasons), at most 3 */
  messages: string[];
}

export interface StoredTrainStatus extends TrainLive {
  checkedAt: string;
  /** Source-specific ids so later checks need only one request */
  stationId: string | null;
  stopId: string | null;
  notifiedDelay: number;
  notifiedCancelled: boolean;
}

export class TrainDataError extends Error {}

// ---------- configuration (DB keys in meta, set by the admin) ----------

const META_KEY = 'train_config';

export interface TrainConfig {
  dbClientId: string | null;
  dbApiKey: string | null;
}

export function readTrainConfig(db: DB): TrainConfig {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(META_KEY) as { value: string } | undefined;
  try {
    const v = row ? JSON.parse(row.value) : {};
    return { dbClientId: v.dbClientId ?? null, dbApiKey: v.dbApiKey ?? null };
  } catch {
    return { dbClientId: null, dbApiKey: null };
  }
}

export function writeTrainConfig(db: DB, v: TrainConfig): void {
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(META_KEY, JSON.stringify(v));
}

// ---------- helpers ----------

/** "ICE 75", "ice75", "IC 8 (Richtung Bern)" → {category: "ICE", number: "75"}; null when there is no number. */
export function parseTrainNumber(v: unknown): { category: string | null; number: string } | null {
  if (typeof v !== 'string') return null;
  const m = v.toUpperCase().match(/\b([A-Z]{1,4})?\s*0*(\d{1,6})\b/);
  if (!m) return null;
  return { category: m[1] ?? null, number: m[2]! };
}

/** "2612191432" (YYMMDDHHMM) → "2026-12-19T14:32" */
export function dbTime(v: string | undefined | null): string | null {
  if (!v || !/^\d{10}$/.test(v)) return null;
  return `20${v.slice(0, 2)}-${v.slice(2, 4)}-${v.slice(4, 6)}T${v.slice(6, 8)}:${v.slice(8, 10)}`;
}

/** "2026-12-19T14:32:00+0100" → "2026-12-19T14:32" (local time as written) */
function isoLocal(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const m = v.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
  return m ? `${m[1]}T${m[2]}` : null;
}

/** Minutes between two local times of the same station (no zone needed). */
function minutesBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}:00Z`) - Date.parse(`${a}:00Z`)) / MIN);
}

const clean = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 20) : typeof v === 'number' ? String(v) : null);

/** Attributes of one XML start tag: `<dp pt="..." pp="7">` → {pt, pp}. Values are entity-decoded. */
function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([a-zA-Z0-9_-]+)="([^"]*)"/g)) {
    out[m[1]!] = m[2]!.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  }
  return out;
}

/** The `<s ...>…</s>` blocks of a timetable document (also self-closing `<s .../>`). */
function stops(xml: string): { s: Record<string, string>; body: string }[] {
  const out: { s: Record<string, string>; body: string }[] = [];
  for (const m of xml.matchAll(/<s\s([^>]*?)(?:\/>|>([\s\S]*?)<\/s>)/g)) out.push({ s: attrs(m[1]!), body: m[2] ?? '' });
  return out;
}

const firstTag = (body: string, name: string): Record<string, string> | null => {
  const m = body.match(new RegExp(`<${name}\\s([^>]*?)\\/?>`));
  return m ? attrs(m[1]!) : null;
};

/** Does a train with category/number fit the wanted one? The number decides; the category only when both have one. */
function sameTrain(want: { category: string | null; number: string }, category: string | null, number: string | null): boolean {
  if (!number || number.replace(/^0+/, '') !== want.number) return false;
  return !want.category || !category || category.toUpperCase() === want.category;
}

// ---------- Deutsche Bahn Timetables ----------

export const DB_BASE = 'https://apis.deutschebahn.com/db-api-marketplace/apis/timetables/v1';

/** First station of a /station/{pattern} answer: {eva, name}. */
export function parseDbStations(xml: string): { eva: string; name: string } | null {
  const m = xml.match(/<station\s([^>]*?)\/?>/);
  if (!m) return null;
  const a = attrs(m[1]!);
  return a.eva ? { eva: a.eva, name: a.name ?? '' } : null;
}

/** The planned departure of the wanted train in a /plan answer: stop id, planned time and platform. */
export function findDbPlanned(xml: string, want: { category: string | null; number: string }, depLocal: string): { stopId: string; pt: string | null; pp: string | null } | null {
  let byTime: { stopId: string; pt: string | null; pp: string | null } | null = null;
  for (const { s, body } of stops(xml)) {
    const tl = firstTag(body, 'tl');
    const dp = firstTag(body, 'dp');
    if (!dp || !s.id) continue;
    const pt = dbTime(dp.pt);
    const hit = { stopId: s.id, pt, pp: dp.pp ?? null };
    if (sameTrain(want, tl?.c ?? null, tl?.n ?? null)) return hit;
    // Regional trains are often known by line ("RE 7") rather than number: same category and same minute is enough.
    if (!byTime && pt === depLocal && (!want.category || (tl?.c ?? '').toUpperCase() === want.category || (dp.l ?? '').toUpperCase() === `${want.category}${want.number}`)) byTime = hit;
  }
  return byTime;
}

/** Changes of one stop in a /fchg answer. */
export function parseDbChanges(xml: string, stopId: string): { ct: string | null; cp: string | null; cancelled: boolean; messages: string[] } {
  const hit = stops(xml).find((x) => x.s.id === stopId);
  if (!hit) return { ct: null, cp: null, cancelled: false, messages: [] };
  const dp = firstTag(hit.body, 'dp');
  const messages = [...hit.body.matchAll(/<m\s([^>]*?)\/?>/g)]
    .map((m) => attrs(m[1]!))
    .filter((a) => a.t === 'h' || a.t === 'f')
    .map((a) => (a.cat ?? '').trim())
    .filter(Boolean);
  return { ct: dbTime(dp?.ct), cp: dp?.cp ?? null, cancelled: dp?.cs === 'c', messages: [...new Set(messages)].slice(0, 3) };
}

async function dbGet(cfg: TrainConfig, path: string, fetchFn: FetchFn): Promise<string | null> {
  let res: Response;
  try {
    res = await fetchFn(`${DB_BASE}${path}`, {
      headers: { 'DB-Client-Id': cfg.dbClientId ?? '', 'DB-Api-Key': cfg.dbApiKey ?? '', accept: 'application/xml' },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    throw new TrainDataError(`Keine Verbindung zur Deutschen Bahn (${(err as Error).message}).`);
  }
  if (res.status === 404) return null;
  if (res.status === 401 || res.status === 403) throw new TrainDataError('Die Deutsche Bahn hat Client-ID oder API-Key abgelehnt (oder die Timetables-API ist nicht abonniert).');
  if (res.status === 429) throw new TrainDataError('Zu viele Anfragen an die Deutsche Bahn.');
  if (!res.ok) throw new TrainDataError(`Deutsche Bahn: Fehler ${res.status}.`);
  return res.text();
}

/** Checks Client-ID and API key with a real station lookup. */
export async function checkDb(cfg: TrainConfig, fetchFn: FetchFn = fetch): Promise<void> {
  const xml = await dbGet(cfg, '/station/Frankfurt', fetchFn);
  if (!xml || !parseDbStations(xml)) throw new TrainDataError('Deutsche Bahn: unerwartete Antwort.');
}

export async function dbStation(cfg: TrainConfig, name: string, fetchFn: FetchFn): Promise<{ eva: string; name: string } | null> {
  const xml = await dbGet(cfg, `/station/${encodeURIComponent(name)}`, fetchFn);
  return xml ? parseDbStations(xml) : null;
}

// ---------- SBB (transport.opendata.ch) ----------

export const SBB_BASE = 'https://transport.opendata.ch/v1';

/** The wanted train in a stationboard answer. */
export function parseSbbBoard(body: any, want: { category: string | null; number: string }, depLocal: string): (TrainLive & { stationId: string | null }) | null {
  const board: any[] = Array.isArray(body?.stationboard) ? body.stationboard : [];
  const station = clean(body?.station?.name);
  const stationId = clean(body?.station?.id);
  const fits = (j: any) => sameTrain(want, clean(j?.category), clean(j?.number)) || (() => {
    // The opendata "number" is sometimes the line; the journey name can hold the train number ("IC 8 734" or "734").
    const n = String(j?.name ?? '').match(/(\d{2,6})\s*$/)?.[1];
    return !!n && sameTrain(want, clean(j?.category), n);
  })();
  const j =
    board.find(fits) ??
    board.find((x) => isoLocal(x?.stop?.departure) === depLocal && (!want.category || String(x?.category ?? '').toUpperCase() === want.category));
  if (!j) return null;
  const sched = isoLocal(j.stop?.departure);
  const prognosis = isoLocal(j.stop?.prognosis?.departure);
  const delay = typeof j.stop?.delay === 'number' ? j.stop.delay : sched && prognosis ? minutesBetween(sched, prognosis) : null;
  const revised = prognosis ?? (sched && delay ? new Date(Date.parse(`${sched}:00Z`) + delay * MIN).toISOString().slice(0, 16) : sched);
  const planned = clean(j.stop?.platform);
  const current = clean(j.stop?.prognosis?.platform) ?? planned;
  return {
    provider: 'sbb',
    station,
    stationId,
    depScheduled: sched,
    depRevised: revised,
    delayMinutes: delay,
    cancelled: j.cancelled === true || j.stop?.cancelled === true || j.stop?.prognosis?.cancelled === true,
    platform: current,
    platformPlanned: planned,
    messages: [],
  };
}

async function sbbBoard(station: string, depLocal: string, fetchFn: FetchFn): Promise<any | null> {
  const dt = `${depLocal.slice(0, 10)} ${new Date(Date.parse(`${depLocal}:00Z`) - 30 * MIN).toISOString().slice(11, 16)}`;
  const url = `${SBB_BASE}/stationboard?station=${encodeURIComponent(station)}&datetime=${encodeURIComponent(dt)}&limit=40&transportations[]=train`;
  let res: Response;
  try {
    res = await fetchFn(url, { signal: AbortSignal.timeout(20_000) });
  } catch (err) {
    throw new TrainDataError(`Keine Verbindung zu transport.opendata.ch (${(err as Error).message}).`);
  }
  if (res.status === 429) throw new TrainDataError('Zu viele Anfragen an transport.opendata.ch.');
  if (!res.ok) throw new TrainDataError(`transport.opendata.ch: Fehler ${res.status}.`);
  try {
    return await res.json();
  } catch {
    throw new TrainDataError('transport.opendata.ch: unerwartete Antwort.');
  }
}

// ---------- one check ----------

/**
 * Asks the right source for one train. `prev` carries the ids found earlier. Returns null when no source knows the
 * station or the train (yet).
 */
export async function checkTrain(
  item: Pick<Item, 'startLocal' | 'details'>,
  prev: Pick<StoredTrainStatus, 'provider' | 'stationId' | 'stopId'> | null,
  cfg: TrainConfig,
  fetchFn: FetchFn,
): Promise<(TrainLive & { stationId: string | null; stopId: string | null }) | null> {
  const want = parseTrainNumber(item.details.trainNumber);
  const from = typeof item.details.from === 'string' ? item.details.from.trim() : '';
  const depLocal = item.startLocal.slice(0, 16);
  if (!want || !from) return null;
  const dbReady = !!cfg.dbClientId && !!cfg.dbApiKey;

  // Deutsche Bahn for German stations (EVA 80…)
  if (dbReady && prev?.provider !== 'sbb') {
    let eva = prev?.provider === 'db' ? prev.stationId : null;
    let stationName: string | null = null;
    if (!eva) {
      const st = await dbStation(cfg, from, fetchFn);
      if (st && st.eva.startsWith('80')) {
        eva = st.eva;
        stationName = st.name;
      }
    }
    if (eva) {
      let stopId = prev?.provider === 'db' ? prev.stopId : null;
      let pt: string | null = null;
      let pp: string | null = null;
      if (!stopId) {
        const date = depLocal.slice(2, 10).replace(/-/g, '');
        const hour = depLocal.slice(11, 13);
        const plan = await dbGet(cfg, `/plan/${eva}/${date}/${hour}`, fetchFn);
        const found = plan ? findDbPlanned(plan, want, depLocal) : null;
        if (!found) return null;
        stationName = stationName ?? attrs(plan!.match(/<timetable\s([^>]*?)>/)?.[1] ?? '').station ?? null;
        ({ stopId, pt, pp } = found);
      }
      const fchg = await dbGet(cfg, `/fchg/${eva}`, fetchFn);
      const ch = fchg ? parseDbChanges(fchg, stopId) : { ct: null, cp: null, cancelled: false, messages: [] };
      // Planned values come from the first check; later checks keep them via the stored status.
      const sched = pt ?? depLocal;
      return {
        provider: 'db',
        station: stationName,
        stationId: eva,
        stopId,
        depScheduled: sched,
        depRevised: ch.ct ?? sched,
        delayMinutes: ch.ct ? minutesBetween(sched, ch.ct) : 0,
        cancelled: ch.cancelled,
        platform: ch.cp ?? pp,
        platformPlanned: pp,
        messages: ch.messages,
      };
    }
  }

  // SBB for Swiss stations (85…)
  const board = await sbbBoard(from, depLocal, fetchFn);
  const id = clean(board?.station?.id);
  if (!id || !id.startsWith('85')) return null;
  const live = parseSbbBoard(board, want, depLocal);
  return live ? { ...live, stopId: null } : null;
}

// ---------- schedule and notifications ----------

/** Window: from 3 h before departure until 30 min after it. */
export function trainWindow(item: Pick<Item, 'startLocal' | 'startTz'>, defaultTz: string): { depAt: number; from: number; until: number } {
  const depAt = toInstant(item.startLocal, item.startTz ?? defaultTz);
  return { depAt, from: depAt - 3 * HOUR, until: depAt + 30 * MIN };
}

/** Every 30 min until 1 h ahead, then every 5 min until departure, then every 10 min. */
export function trainInterval(depAt: number, now: number, live: TrainLive | null): number {
  if (live?.cancelled) return 2 * HOUR;
  const ahead = depAt - now;
  if (ahead > HOUR) return 30 * MIN;
  if (ahead > 0) return 5 * MIN;
  return 10 * MIN;
}

const hhmm = (local: string | null) => (local ? local.slice(11, 16) : '?');

/** The notification for a status change, or null. Platform changes are announced by the place-change logic. */
export function trainNotice(item: Pick<Item, 'title' | 'details'>, live: TrainLive, prev: Pick<StoredTrainStatus, 'notifiedDelay' | 'notifiedCancelled'> | null): { title: string; body: string } | null {
  const name = typeof item.details.trainNumber === 'string' && item.details.trainNumber.trim() ? item.details.trainNumber.trim() : item.title;
  const src = live.provider === 'db' ? 'Deutsche Bahn' : 'SBB';
  if (live.cancelled && !prev?.notifiedCancelled) return { title: `❌ ${name} fällt aus`, body: `${item.title}: Der Zug fällt laut ${src} aus. Bitte eine andere Verbindung suchen.` };
  if (live.cancelled || live.delayMinutes === null) return null;
  const before = prev?.notifiedDelay ?? 0;
  const now = live.delayMinutes;
  if (Math.abs(now - before) < 5 || (now < 5 && before < 5)) return null;
  if (now < 5) return { title: `✅ ${name} wieder pünktlich`, body: `${item.title}: Abfahrt ${hhmm(live.depRevised ?? live.depScheduled)}.` };
  const reason = live.messages.length ? ` Grund: ${live.messages[0]}.` : '';
  return { title: `⏱️ ${name}: +${now} min`, body: `${item.title}: Abfahrt neu ${hhmm(live.depRevised)} statt ${hhmm(live.depScheduled)}${live.platform ? `, Gleis ${live.platform}` : ''}.${reason}` };
}

type Row = Record<string, any>;

export function readTrainStatus(db: DB, itemId: string): (StoredTrainStatus & { error: string | null }) | null {
  const row = db.prepare('SELECT data, error FROM train_status WHERE item_id = ?').get(itemId) as Row | undefined;
  if (!row?.data) return row?.error ? ({ error: row.error } as any) : null;
  try {
    return { ...JSON.parse(row.data), error: row.error ?? null };
  } catch {
    return null;
  }
}

function saveError(db: DB, itemId: string, now: number, next: number, message: string): void {
  db.prepare(
    `INSERT INTO train_status (item_id, data, checked_at, next_check_at, error) VALUES (?, NULL, ?, ?, ?)
     ON CONFLICT(item_id) DO UPDATE SET next_check_at = excluded.next_check_at, error = excluded.error, checked_at = excluded.checked_at`,
  ).run(itemId, new Date(now).toISOString(), next, message.slice(0, 300));
}

/** One pass over all trains that are due. Returns the number of trains checked. */
export async function runTrainTick({ db, defaultTz, senders, fetchFn = fetch }: { db: DB; defaultTz: string; senders: Senders; fetchFn?: FetchFn }, now = Date.now()): Promise<number> {
  const cfg = readTrainConfig(db);
  const rows = db.prepare("SELECT * FROM items WHERE type = 'train'").all() as Row[];
  let checked = 0;
  for (const row of rows) {
    const item = itemFromRow(row);
    if (!parseTrainNumber(item.details.trainNumber) || !/T\d{2}:\d{2}/.test(item.startLocal)) continue;
    const w = trainWindow(item, defaultTz);
    if (now < w.from || now > w.until) continue;
    const state = db.prepare('SELECT next_check_at FROM train_status WHERE item_id = ?').get(item.id) as Row | undefined;
    if (state && Number(state.next_check_at) > now) continue;

    const prevFull = readTrainStatus(db, item.id);
    const prev = prevFull && prevFull.provider ? prevFull : null;
    let live: Awaited<ReturnType<typeof checkTrain>> = null;
    checked++;
    try {
      live = await checkTrain(item, prev, cfg, fetchFn);
    } catch (err) {
      saveError(db, item.id, now, now + 15 * MIN, (err as Error).message);
      continue;
    }
    if (!live) {
      saveError(db, item.id, now, now + 30 * MIN, 'Bahnhof oder Zug bei der Bahn (noch) nicht gefunden. Live-Daten gibt es für Bahnhöfe in Deutschland (mit DB-Zugang) und der Schweiz.');
      continue;
    }
    // Keep the planned values of the first check (DB returns them only from /plan).
    if (prev && live.provider === 'db' && prev.provider === 'db') {
      live.depScheduled = prev.depScheduled ?? live.depScheduled;
      live.platformPlanned = prev.platformPlanned ?? live.platformPlanned;
      if (!live.platform) live.platform = live.platformPlanned;
      if (live.depScheduled && live.depRevised) live.delayMinutes = minutesBetween(live.depScheduled, live.depRevised);
      live.station = live.station ?? prev.station;
    }

    const notice = trainNotice(item, live, prev);
    const stored: StoredTrainStatus = {
      ...live,
      checkedAt: new Date(now).toISOString(),
      notifiedDelay: notice && !live.cancelled && live.delayMinutes !== null ? live.delayMinutes : (prev?.notifiedDelay ?? 0),
      notifiedCancelled: live.cancelled || !!prev?.notifiedCancelled,
    };
    db.prepare(
      `INSERT INTO train_status (item_id, data, checked_at, next_check_at, error) VALUES (?, ?, ?, ?, NULL)
       ON CONFLICT(item_id) DO UPDATE SET data = excluded.data, checked_at = excluded.checked_at, next_check_at = excluded.next_check_at, error = NULL`,
    ).run(item.id, JSON.stringify(stored), stored.checkedAt, now + trainInterval(w.depAt, now, live));

    if (notice && w.depAt > now - 15 * MIN) {
      const members = db.prepare('SELECT user_id FROM trip_members WHERE trip_id = ?').all(item.tripId) as Row[];
      for (const { user_id: userId } of members) {
        const prefs = readSettings(db, userId).notifications;
        if (!prefs.enabled || !prefs.flightStatus) continue;
        await deliverToUser(db, senders, userId, { ...notice, url: `/trips/${item.tripId}`, tag: `live:${item.id}` });
      }
    }

    // A new platform goes into the entry (announced to the members like a manual change).
    const current = typeof item.details.platform === 'string' ? item.details.platform.trim() : item.details.platform;
    if (live.platform && live.platform !== current) {
      const after = { ...item, details: { ...item.details, platform: live.platform } };
      const changes = placeChanges(item, after);
      db.prepare('UPDATE items SET details = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(after.details), new Date(now).toISOString(), item.id);
      touchTrip(db, item.tripId);
      if (changes.length) await announcePlaceChange({ db, ...senders, defaultTz }, after, changes, null, now);
    }
  }
  return checked;
}
