/**
 * Live train status: delay, platform and cancellation of one train at its departure station.
 *
 * Two sources, chosen by the station:
 * - Deutsche Bahn "OpenBoards" API (DB API Marketplace, Client-ID + API key set by the admin): stations with an EVA
 *   number starting with 80 (Germany). One POST /departures gives planned and current time, platform and cancellation.
 * - transport.opendata.ch (SBB data, no key): Swiss stations (ids starting with 85). It also finds the EVA number of a
 *   station by name, which OpenBoards cannot do.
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
  // "RE 6 (89726)" as in DB Navigator: line first, train number in brackets. The number identifies the train.
  const line = v.toUpperCase().match(/\b([A-Z]{1,4})\s*\d{0,3}\s*\((?:ZUG(?:NR\.?|NUMMER)?\s*)?0*(\d{3,6})\)/);
  if (line) return { category: line[1]!, number: line[2]! };
  const m = v.toUpperCase().match(/\b([A-Z]{1,4})?\s*0*(\d{1,6})\b/);
  if (!m) return null;
  return { category: m[1] ?? null, number: m[2]! };
}

/** "2026-12-19T14:32:00+0100" → "2026-12-19T14:32" (local time as written) */
function isoLocal(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const m = v.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
  return m ? `${m[1]}T${m[2]}` : null;
}

/** Minutes between two local times of the same station (no zone needed). */
export function minutesBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}:00Z`) - Date.parse(`${a}:00Z`)) / MIN);
}

const clean = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 20) : typeof v === 'number' ? String(v) : null);

/** Does a train with category/number fit the wanted one? The number decides; the category only when both have one. */
function sameTrain(want: { category: string | null; number: string }, category: string | null, number: string | null): boolean {
  if (!number || number.replace(/^0+/, '') !== want.number) return false;
  return !want.category || !category || category.toUpperCase() === want.category;
}

// ---------- Deutsche Bahn OpenBoards ----------

/**
 * OpenBoards replaced the Timetables API (no new subscriptions since 11/2026, shutdown about mid-2027). POST with JSON,
 * same headers. Format after the DB announcement and an open-source client (db-timetable-mcp 3.0), not tried live.
 */
export const DB_BASE = 'https://apis.deutschebahn.com/db-api-marketplace/apis/open-boards/v1';

/** ISO time with zone → local "YYYY-MM-DDTHH:MM" in `tz`; without zone the text is taken as it stands. */
export function localAt(v: unknown, tz: string): string | null {
  if (typeof v !== 'string') return null;
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(v)) return isoLocal(v);
  const t = Date.parse(v);
  if (Number.isNaN(t)) return null;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(t))
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

const MESSAGE_GROUPS = ['disruptions', 'risCauseCodes', 'risQualityDeviations'] as const;

/** The wanted departure in an OpenBoards /departures answer. `journeyId` from an earlier check wins. */
export function parseDbBoard(
  body: any,
  want: { category: string | null; number: string },
  depLocal: string,
  tz: string,
  eva: string,
  journeyId: string | null = null,
): (TrainLive & { stationId: string; stopId: string | null }) | null {
  const list: any[] = Array.isArray(body?.departures) ? body.departures : [];
  const category = (e: any) => clean(e?.transport?.category);
  const line = (e: any) => String(e?.transport?.line?.name ?? '').toUpperCase().replace(/\s+/g, '');
  const e =
    (journeyId ? list.find((x) => x?.journeyId === journeyId) : undefined) ??
    list.find((x) => sameTrain(want, category(x), clean(x?.transport?.journeyNumber))) ??
    // Regional trains are often known by line ("RE 7"): same category and line, or same minute and category.
    list.find((x) => localAt(x?.timeSchedule, tz) === depLocal && (!want.category || (category(x) ?? '').toUpperCase() === want.category ||
      line(x) === `${want.category}${want.number}`));
  if (!e) return null;
  const texts = new Map<number, string>();
  for (const g of MESSAGE_GROUPS) {
    for (const m of Array.isArray(body?.messages?.[g]) ? body.messages[g] : []) {
      const d = Array.isArray(m?.descriptions) ? (m.descriptions.find((x: any) => x?.language === 'deu') ?? m.descriptions[0]) : null;
      const t = String(d?.textShort || d?.text || '').trim();
      if (typeof m?.messageID === 'number' && t) texts.set(m.messageID, t.slice(0, 80));
    }
  }
  const messages = [...new Set((Array.isArray(e.messages) ? e.messages : []).map((id: number) => texts.get(id)).filter(Boolean) as string[])].slice(0, 3);
  const sched = localAt(e.timeSchedule, tz);
  const revised = localAt(e.time, tz) ?? sched;
  const ts = Date.parse(e.timeSchedule);
  const tr = Date.parse(e.time);
  const place = Array.isArray(body?.stopPlaces) ? body.stopPlaces.find((p: any) => p?.evaNumber === (e.evaNumber ?? eva)) : null;
  const names: any[] = Array.isArray(place?.localizedNames) ? place.localizedNames : [];
  const planned = clean(e.platformSchedule?.name);
  return {
    provider: 'db',
    station: clean((names.find((n) => n?.language === 'deu') ?? names[0])?.name)?.slice(0, 60) ?? null,
    stationId: eva,
    stopId: clean(e.journeyId) ? String(e.journeyId) : null,
    depScheduled: sched,
    depRevised: revised,
    delayMinutes: Number.isNaN(ts) || Number.isNaN(tr) ? 0 : Math.round((tr - ts) / MIN),
    cancelled: e.cancelled === true || e.journeyInfo?.journeyCancelled === true,
    platform: clean(e.platform?.name) ?? planned,
    platformPlanned: planned,
    messages,
  };
}

async function dbPost(cfg: TrainConfig, path: string, body: unknown, fetchFn: FetchFn): Promise<any | null> {
  let res: Response;
  try {
    res = await fetchFn(`${DB_BASE}${path}`, {
      method: 'POST',
      headers: { 'DB-Client-Id': cfg.dbClientId ?? '', 'DB-Api-Key': cfg.dbApiKey ?? '', 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    throw new TrainDataError(`Keine Verbindung zur Deutschen Bahn (${(err as Error).message}).`);
  }
  if (res.status === 404) return null;
  if (res.status === 401 || res.status === 403) throw new TrainDataError('Die Deutsche Bahn hat Client-ID oder API-Key abgelehnt (oder „OpenBoards“ ist nicht abonniert).');
  if (res.status === 429) throw new TrainDataError('Zu viele Anfragen an die Deutsche Bahn.');
  if (!res.ok) throw new TrainDataError(`Deutsche Bahn: Fehler ${res.status}.`);
  try {
    return await res.json();
  } catch {
    throw new TrainDataError('Deutsche Bahn: unerwartete Antwort.');
  }
}

/** Departures at one station from `fromMs` for `minutes`. */
export function dbDepartures(cfg: TrainConfig, eva: string, fromMs: number, minutes: number, fetchFn: FetchFn): Promise<any | null> {
  return dbPost(cfg, '/departures', {
    stopPlaceOrStation: { evaNumbers: [eva], boardConfigurations: ['NONE'] },
    timeWindow: { timeStart: new Date(fromMs).toISOString(), timeEnd: new Date(fromMs + minutes * MIN).toISOString() },
    maxEntriesPerTransportType: 50,
    languages: ['deu'],
  }, fetchFn);
}

/** Arrivals at one station from `fromMs` for `minutes` (same format as departures, list `arrivals`). */
export function dbArrivals(cfg: TrainConfig, eva: string, fromMs: number, minutes: number, fetchFn: FetchFn): Promise<any | null> {
  return dbPost(cfg, '/arrivals', {
    stopPlaceOrStation: { evaNumbers: [eva], boardConfigurations: ['NONE'] },
    timeWindow: { timeStart: new Date(fromMs).toISOString(), timeEnd: new Date(fromMs + minutes * MIN).toISOString() },
    maxEntriesPerTransportType: 50,
    languages: ['deu'],
  }, fetchFn);
}

/** Checks Client-ID and API key with a real board (Frankfurt (Main) Hbf, next 10 minutes) and the station search (StaDa). */
export async function checkDb(cfg: TrainConfig, fetchFn: FetchFn = fetch, now = Date.now()): Promise<void> {
  const body = await dbDepartures(cfg, '8000105', now, 10, fetchFn);
  if (!body || typeof body !== 'object' || (!Array.isArray(body.departures) && !body.meta)) throw new TrainDataError('Deutsche Bahn: unerwartete Antwort.');
  const st = await stadaFind(cfg, 'Frankfurt (Main) Hbf', fetchFn);
  if (st?.id !== '8000105') throw new TrainDataError('Deutsche Bahn (Bahnhofssuche): Frankfurt (Main) Hbf nicht gefunden.');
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

// ---------- station lookup ----------

export const STADA_BASE = 'https://apis.deutschebahn.com/db-api-marketplace/apis/station-data/v2';

/** Words of a station name for comparing: lower case, umlauts spelled out, "Hauptbahnhof"/"HB" = "hbf". */
export function stationWords(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/ß/g, 'ss').replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/hauptbahnhof/g, ' hbf ')
    .replace(/(fern|regional)bahnhof/g, ' $1bf ')
    .replace(/\bfrankfurt\s*(\(\s*m\s*\)|a\.\s*m\.)/g, 'frankfurt main ')
    .split(/[^a-z0-9]+/)
    .filter((w) => w && w !== 'am')
    .map((w) => (w === 'hb' ? 'hbf' : w));
}

/** 2 = same words, 1 = every word of the entry is in the candidate, 0 = no match. */
export function stationScore(wanted: string, candidate: string): number {
  const want = stationWords(wanted);
  const cand = stationWords(candidate);
  if (!want.length || !want.every((w) => cand.includes(w))) return 0;
  return want.length === cand.length ? 2 : 1;
}

/** Best station of a StaDa answer: closest name, then the bigger station (category 1 = largest). EVA = main number. */
export function pickStada(body: any, name: string): { id: string; name: string } | null {
  const list: any[] = Array.isArray(body?.result) ? body.result : [];
  let best: { id: string; name: string; score: number; cat: number } | null = null;
  for (const st of list) {
    const stName = typeof st?.name === 'string' && st.name.trim() ? st.name.trim().slice(0, 80) : null;
    const evas: any[] = Array.isArray(st?.evaNumbers) ? st.evaNumbers : [];
    const eva = evas.find((e) => e?.isMain) ?? evas[0];
    const id = eva?.number != null ? String(eva.number) : '';
    if (!stName || !/^\d{7}$/.test(id)) continue;
    const score = stationScore(name, stName);
    const cat = typeof st?.category === 'number' ? st.category : 99;
    if (score && (!best || score > best.score || (score === best.score && cat < best.cat))) best = { id, name: stName, score, cat };
  }
  return best ? { id: best.id, name: best.name } : null;
}

/** German station over DB StaDa (same Client-ID/API-Key as OpenBoards): search by the first word, then pick by name. */
export async function stadaFind(cfg: TrainConfig, name: string, fetchFn: FetchFn): Promise<{ id: string; name: string } | null> {
  const first = name.match(/[\p{L}]{2,}/u)?.[0];
  if (!first) return null;
  let res: Response;
  try {
    res = await fetchFn(`${STADA_BASE}/stations?searchstring=${encodeURIComponent(`${first}*`)}`, {
      headers: { 'DB-Client-Id': cfg.dbClientId ?? '', 'DB-Api-Key': cfg.dbApiKey ?? '', accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    throw new TrainDataError(`Keine Verbindung zur Deutschen Bahn (${(err as Error).message}).`);
  }
  if (res.status === 404) return null;
  if (res.status === 401 || res.status === 403) throw new TrainDataError('Die Deutsche Bahn hat die Bahnhofssuche abgelehnt („StaDa - Station Data“ ist nicht abonniert?).');
  if (res.status === 429) throw new TrainDataError('Zu viele Anfragen an die Deutsche Bahn.');
  if (!res.ok) throw new TrainDataError(`Deutsche Bahn (Bahnhofssuche): Fehler ${res.status}.`);
  try {
    return pickStada(await res.json(), name);
  } catch {
    throw new TrainDataError('Deutsche Bahn (Bahnhofssuche): unerwartete Antwort.');
  }
}

/** Swiss station over transport.opendata.ch. Only 85… ids with a fitting name count: for German stations it gives no EVA numbers. */
export async function sbbFind(name: string, fetchFn: FetchFn): Promise<{ id: string; name: string } | null> {
  let res: Response;
  try {
    res = await fetchFn(`${SBB_BASE}/locations?query=${encodeURIComponent(name)}&type=station`, { signal: AbortSignal.timeout(20_000) });
  } catch (err) {
    throw new TrainDataError(`Keine Verbindung zu transport.opendata.ch (${(err as Error).message}).`);
  }
  if (res.status === 429) throw new TrainDataError('Zu viele Anfragen an transport.opendata.ch.');
  if (!res.ok) throw new TrainDataError(`transport.opendata.ch: Fehler ${res.status}.`);
  let body: any;
  try {
    body = await res.json();
  } catch {
    throw new TrainDataError('transport.opendata.ch: unerwartete Antwort.');
  }
  const st = (Array.isArray(body?.stations) ? body.stations : []).find(
    (s: any) => /^85\d{5}$/.test(String(s?.id ?? '')) && stationScore(name, String(s?.name ?? '')) > 0,
  );
  return st ? { id: String(st.id), name: clean(st.name) ?? name } : null;
}

/** Swiss stations first (no key needed), then German ones over StaDa when DB access is set up. */
export async function findStation(name: string, cfg: TrainConfig, fetchFn: FetchFn): Promise<{ id: string; name: string } | null> {
  let sbbError: Error | null = null;
  try {
    const ch = await sbbFind(name, fetchFn);
    if (ch) return ch;
  } catch (err) {
    sbbError = err as Error;
  }
  if (cfg.dbClientId && cfg.dbApiKey) {
    const de = await stadaFind(cfg, name, fetchFn);
    if (de) return de;
  }
  if (sbbError) throw sbbError;
  return null;
}

/**
 * Asks the right source for one train. `prev` carries the ids found earlier. Returns null when no source knows the
 * station or the train (yet). German stations (EVA 80…) need DB access; Swiss ones (85…) go to the SBB data.
 */
export async function checkTrain(
  item: Pick<Item, 'startLocal' | 'startTz' | 'details'>,
  prev: Pick<StoredTrainStatus, 'provider' | 'stationId' | 'stopId' | 'station'> | null,
  cfg: TrainConfig,
  fetchFn: FetchFn,
): Promise<(TrainLive & { stationId: string | null; stopId: string | null }) | null> {
  const want = parseTrainNumber(item.details.trainNumber);
  const from = typeof item.details.from === 'string' ? item.details.from.trim() : '';
  const depLocal = item.startLocal.slice(0, 16);
  if (!want || !from) return null;
  const dbReady = !!cfg.dbClientId && !!cfg.dbApiKey;

  const station = prev?.stationId ? { id: prev.stationId, name: prev.station ?? from } : await findStation(from, cfg, fetchFn);
  if (!station) return null;

  if (station.id.startsWith('80')) {
    if (!dbReady) return null;
    const tz = item.startTz ?? 'Europe/Berlin';
    const depAt = toInstant(depLocal, tz);
    // From 30 min before to 3 h after the planned departure, so a late train is still on the board.
    const board = await dbDepartures(cfg, station.id, depAt - 30 * MIN, 210, fetchFn);
    const live = board ? parseDbBoard(board, want, depLocal, tz, station.id, prev?.provider === 'db' ? prev.stopId : null) : null;
    return live ? { ...live, station: live.station ?? station.name } : null;
  }

  if (station.id.startsWith('85')) {
    const board = await sbbBoard(from, depLocal, fetchFn);
    const live = board ? parseSbbBoard(board, want, depLocal) : null;
    return live ? { ...live, stationId: live.stationId ?? station.id, stopId: null } : null;
  }
  return null;
}

// ---------- next trains in the same direction (1.11.0) ----------

export interface NextTrain {
  /** "ICE 517" */
  train: string;
  /** Local departure time (current, else planned) */
  time: string;
  platform: string | null;
}

/**
 * Trains of an OpenBoards /departures answer that go to `target`: its EVA number or name is the destination or one of
 * the stops ("via"). `skip` is the missed train. The board may name only some stops, so a train can be left out.
 */
export function pickNextTrains(body: any, target: { id: string | null; name: string }, afterLocal: string, tz: string, skip: string | null, max = 2): NextTrain[] {
  const names = new Map<string, string[]>();
  for (const p of Array.isArray(body?.stopPlaces) ? body.stopPlaces : []) {
    names.set(String(p?.evaNumber), (Array.isArray(p?.localizedNames) ? p.localizedNames : []).map((n: any) => String(n?.name ?? '')));
  }
  const fits = (n: string) => !!n && (stationScore(target.name, n) > 0 || stationScore(n, target.name) > 0);
  const out: (NextTrain & { at: string })[] = [];
  for (const e of Array.isArray(body?.departures) ? body.departures : []) {
    if (e?.cancelled === true || e?.journeyInfo?.journeyCancelled === true || e?.noPassengerChange === true) continue;
    const category = clean(e?.transport?.category);
    const number = clean(e?.transport?.journeyNumber);
    if (!number || number === skip || /^bus$/i.test(category ?? '')) continue;
    const info = e.journeyInfo ?? {};
    const stops: any[] = [...(Array.isArray(e.transport?.via) ? e.transport.via : []), info.differingDestination ?? info.destination].filter((s) => s && s.cancelled !== true);
    const evas = [...stops.map((s) => String(s.evaNumber)), ...(info.differingDestination ? [] : (e.transport?.direction?.stopPlaces ?? []).map((s: any) => String(s?.evaNumber)))];
    const texts: string[] = info.differingDestination ? [] : (e.transport?.direction?.texts ?? []).map(String);
    if (!evas.some((id) => id === target.id || (names.get(id) ?? []).some(fits)) && !texts.some(fits)) continue;
    const time = localAt(e.time, tz) ?? localAt(e.timeSchedule, tz);
    if (!time || time < afterLocal) continue;
    out.push({ train: `${category ? `${category} ` : ''}${number}`, time, at: time, platform: clean(e.platform?.name) ?? clean(e.platformSchedule?.name) });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at)).slice(0, max).map(({ at: _a, ...t }) => t);
}

/** Direct trains of a transport.opendata.ch /connections answer. */
export function pickSbbTrains(body: any, afterLocal: string, skip: string | null, max = 2): NextTrain[] {
  const out: NextTrain[] = [];
  for (const c of Array.isArray(body?.connections) ? body.connections : []) {
    const rides = (Array.isArray(c?.sections) ? c.sections : []).filter((s: any) => s?.journey);
    if (rides.length !== 1) continue;
    const j = rides[0].journey;
    const number = clean(j.number);
    const dep = rides[0].departure ?? c.from;
    const time = isoLocal(dep?.prognosis?.departure) ?? isoLocal(dep?.departure);
    if (!time || time < afterLocal || (skip && number?.replace(/^0+/, '') === skip)) continue;
    out.push({ train: [clean(j.category), number].filter(Boolean).join(' ') || 'Zug', time, platform: clean(dep?.prognosis?.platform) ?? clean(dep?.platform) });
  }
  return out.sort((a, b) => a.time.localeCompare(b.time)).slice(0, max);
}

/** The next direct trains from a station (German EVA number, else over the SBB data) towards `to`, leaving at or after `afterLocal`. */
export async function findNextTrains(
  { stationId, from, to, afterLocal, tz, skip }: { stationId: string | null; from: string; to: string; afterLocal: string; tz: string; skip: string | null },
  cfg: TrainConfig,
  fetchFn: FetchFn,
): Promise<NextTrain[]> {
  if (stationId?.startsWith('80')) {
    if (!cfg.dbClientId || !cfg.dbApiKey) return [];
    const target = await findStation(to, cfg, fetchFn).catch(() => null);
    const board = await dbDepartures(cfg, stationId, toInstant(afterLocal, tz), 240, fetchFn);
    return board ? pickNextTrains(board, { id: target?.id ?? null, name: to }, afterLocal, tz, skip) : [];
  }
  if (!stationId?.startsWith('85')) return [];
  const url = `${SBB_BASE}/connections?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&date=${afterLocal.slice(0, 10)}&time=${afterLocal.slice(11, 16)}&limit=6&transportations[]=train`;
  let res: Response;
  try {
    res = await fetchFn(url, { signal: AbortSignal.timeout(20_000) });
  } catch (err) {
    throw new TrainDataError(`Keine Verbindung zu transport.opendata.ch (${(err as Error).message}).`);
  }
  if (!res.ok) throw new TrainDataError(`transport.opendata.ch: Fehler ${res.status}.`);
  return pickSbbTrains(await res.json().catch(() => null), afterLocal, skip);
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
    // Keep the planned values of the first check (they stay the reference for the delay).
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
