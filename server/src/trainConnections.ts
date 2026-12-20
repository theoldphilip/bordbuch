/**
 * Transfers between two trains (1.9.0): train A arrives at the station where train B departs, B is the next train of the
 * trip and leaves within 3 h. The server compares A's live arrival (Deutsche Bahn OpenBoards /arrivals at that station;
 * otherwise estimated from A's departure delay) with B's live departure and warns each member when the transfer gets
 * tighter than planned and shorter than 5 minutes (with the personal time need) or is missed. Nothing in the plan changes.
 */
import type { DB } from './db.ts';
import { itemFromRow, type Item } from './model.ts';
import { deliverToUser, type Senders } from './push.ts';
import { readSettings } from './settings.ts';
import { needOf, toInstant, type Need, type Pace } from './timeline.ts';
import {
  dbArrivals,
  findStation,
  parseDbBoard,
  parseTrainNumber,
  readTrainConfig,
  readTrainStatus,
  stationScore,
  type FetchFn,
} from './trainStatus.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
/** Normal time to change trains; the personal time need is applied on top. */
export const TRANSFER_MIN = 5 * MIN;

export type ConnectionLevel = 'ok' | 'tight' | 'missed';

export interface ConnectionPair {
  from: Item;
  to: Item;
  /** The transfer station as written in B ("Von") */
  station: string;
  arrAt: number;
  depAt: number;
  plannedMinutes: number;
}

export interface ConnectionData {
  station: string;
  /** Local times at the transfer station */
  arrScheduled: string | null;
  arrRevised: string | null;
  arrDelay: number | null;
  /** true: A's arrival was estimated from its departure delay (no arrival board) */
  estimated: boolean;
  arrCancelled: boolean;
  depScheduled: string | null;
  depRevised: string | null;
  nextCancelled: boolean;
  plannedMinutes: number;
  minutes: number;
  checkedAt: string;
  /** Last level each member was told about */
  notified: Record<string, ConnectionLevel>;
}

const hasTime = (v: string | null | undefined): v is string => !!v && /T\d{2}:\d{2}/.test(v);
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const tzOf = (i: Item, end: boolean, defaultTz: string) => (end ? (i.endTz ?? i.startTz) : i.startTz) ?? defaultTz;
const addMin = (local: string, minutes: number) => new Date(Date.parse(`${local}:00Z`) + minutes * MIN).toISOString().slice(0, 16);

/** Transfers of one trip: each train with arrival time and the next train leaving from the same station within 3 h. */
export function findConnections(items: Item[], defaultTz: string): ConnectionPair[] {
  const trains = items
    .filter((i) => i.type === 'train' && hasTime(i.startLocal))
    .map((i) => ({ i, dep: toInstant(i.startLocal, tzOf(i, false, defaultTz)) }))
    .sort((a, b) => a.dep - b.dep);
  const out: ConnectionPair[] = [];
  for (let k = 0; k + 1 < trains.length; k++) {
    const a = trains[k]!.i;
    const b = trains[k + 1]!;
    if (!hasTime(a.endLocal) || !parseTrainNumber(a.details.trainNumber)) continue;
    const to = text(a.details.to);
    const from = text(b.i.details.from);
    if (!to || !from || (stationScore(to, from) === 0 && stationScore(from, to) === 0)) continue;
    const arrAt = toInstant(a.endLocal, tzOf(a, true, defaultTz));
    const planned = Math.round((b.dep - arrAt) / MIN);
    if (planned < 0 || planned > 180) continue;
    out.push({ from: a, to: b.i, station: from, arrAt, depAt: b.dep, plannedMinutes: planned });
  }
  return out;
}

/** Level for one member: missed below 0 min; tight when shorter than planned and than the (personal) transfer time. */
export function connectionLevel(minutes: number, plannedMinutes: number, need: Need): ConnectionLevel {
  if (minutes < 0) return 'missed';
  if (minutes * MIN < need.used && minutes < plannedMinutes) return 'tight';
  return 'ok';
}

const rank: Record<ConnectionLevel, number> = { ok: 0, tight: 1, missed: 2 };
const needText = (n: Need) => (n.personal === n.normal ? `${n.normal / MIN} min` : `${n.normal / MIN} min normal, ${n.personal / MIN} min persönlich`);
const hhmm = (local: string | null) => (local ? local.slice(11, 16) : '?');
const trainName = (i: Item) => text(i.details.trainNumber) || i.title;

/** Notification when the level got worse, or back to ok after a warning. */
export function connectionNotice(
  pair: Pick<ConnectionPair, 'from' | 'to'>,
  d: Pick<ConnectionData, 'station' | 'arrRevised' | 'arrDelay' | 'estimated' | 'depRevised' | 'minutes'>,
  level: ConnectionLevel,
  before: ConnectionLevel,
  need: Need,
): { title: string; body: string } | null {
  if (level === before || (rank[level] < rank[before] && level !== 'ok')) return null;
  const a = trainName(pair.from);
  const b = trainName(pair.to);
  const arr = `${a} kommt ${hhmm(d.arrRevised)} an${d.arrDelay && d.arrDelay > 0 ? ` (+${d.arrDelay} min)` : ''}${d.estimated ? ' (geschätzt aus der Abfahrt)' : ''}`;
  if (level === 'missed') return { title: `❌ Anschluss in ${d.station} wird nicht erreicht`, body: `${arr}, ${b} fährt schon ${hhmm(d.depRevised)}. Bitte eine andere Verbindung suchen.` };
  if (level === 'tight') return { title: `⚠️ Anschluss in Gefahr: ${d.station}`, body: `${arr}, ${b} fährt ${hhmm(d.depRevised)}. Nur noch ${d.minutes} min zum Umsteigen (nötig: ${needText(need)}).` };
  return { title: `✅ Anschluss in ${d.station} wieder sicher`, body: `${d.minutes} min zum Umsteigen in ${b} (Abfahrt ${hhmm(d.depRevised)}).` };
}

type Row = Record<string, any>;

export function readConnection(db: DB, itemId: string): (ConnectionData & { nextItemId: string; error: string | null }) | null {
  const row = db.prepare('SELECT next_item_id, data, error FROM train_connections WHERE item_id = ?').get(itemId) as Row | undefined;
  if (!row) return null;
  try {
    return row.data ? { ...JSON.parse(row.data), nextItemId: row.next_item_id, error: row.error ?? null } : null;
  } catch {
    return null;
  }
}

/** For the apps: the transfers of a trip with the level for this user. */
export function connectionsForUser(db: DB, tripId: string, userId: string, defaultTz: string): Record<string, unknown> {
  const items = (db.prepare("SELECT * FROM items WHERE trip_id = ? AND type = 'train'").all(tripId) as Row[]).map(itemFromRow);
  const pace = readSettings(db, userId).pace as Pace;
  const need = needOf(TRANSFER_MIN, pace);
  const out: Record<string, unknown> = {};
  for (const pair of findConnections(items, defaultTz)) {
    const c = readConnection(db, pair.from.id);
    if (!c || c.nextItemId !== pair.to.id) continue;
    const { notified: _n, ...rest } = c;
    out[pair.from.id] = {
      ...rest,
      level: c.nextCancelled ? 'ok' : connectionLevel(c.minutes, c.plannedMinutes, need),
      needMinutes: need.used / MIN,
      needNormalMinutes: need.normal / MIN,
    };
  }
  return out;
}

/** One pass over all transfers that are due. Returns the number checked. */
export async function runConnectionTick(
  { db, defaultTz, senders, fetchFn = fetch }: { db: DB; defaultTz: string; senders: Senders; fetchFn?: FetchFn },
  now = Date.now(),
): Promise<number> {
  const cfg = readTrainConfig(db);
  const dbReady = !!cfg.dbClientId && !!cfg.dbApiKey;
  const byTrip = new Map<string, Item[]>();
  for (const r of db.prepare("SELECT * FROM items WHERE type = 'train'").all() as Row[]) {
    const i = itemFromRow(r);
    byTrip.set(i.tripId, [...(byTrip.get(i.tripId) ?? []), i]);
  }
  let checked = 0;
  for (const [tripId, items] of byTrip) {
    for (const pair of findConnections(items, defaultTz)) {
      const from = Math.max(trainDep(pair.from, defaultTz) - 30 * MIN, pair.arrAt - 3 * HOUR);
      if (now < from || now > pair.depAt + 20 * MIN) continue;
      const state = db.prepare('SELECT next_check_at, next_item_id FROM train_connections WHERE item_id = ?').get(pair.from.id) as Row | undefined;
      if (state && state.next_item_id === pair.to.id && Number(state.next_check_at) > now) continue;
      checked++;
      const next = now + (pair.arrAt - now > HOUR ? 15 * MIN : 5 * MIN);
      const prev = state?.next_item_id === pair.to.id ? readConnection(db, pair.from.id) : null;
      let data: ConnectionData | null;
      try {
        data = await checkConnection(pair, cfg, dbReady, db, defaultTz, fetchFn, now);
      } catch (err) {
        saveRow(db, pair, null, now, now + 15 * MIN, (err as Error).message);
        continue;
      }
      if (!data) {
        saveRow(db, pair, null, now, next, 'Ankunft des ersten Zugs (noch) nicht bekannt.');
        continue;
      }
      data.notified = { ...(prev?.notified ?? {}) };
      const members = db.prepare('SELECT user_id FROM trip_members WHERE trip_id = ?').all(tripId) as Row[];
      for (const { user_id: userId } of members) {
        const settings = readSettings(db, userId);
        const need = needOf(TRANSFER_MIN, settings.pace as Pace);
        const level = data.nextCancelled ? 'ok' : connectionLevel(data.minutes, data.plannedMinutes, need);
        const before = data.notified[userId] ?? 'ok';
        const notice = connectionNotice(pair, data, level, before, need);
        if (level !== before && (notice || level !== 'ok')) data.notified[userId] = level;
        if (notice && settings.notifications.enabled && settings.notifications.flightStatus) {
          await deliverToUser(db, senders, userId, { ...notice, url: `/trips/${tripId}`, tag: `transfer:${pair.from.id}` });
        }
      }
      saveRow(db, pair, data, now, next, null);
    }
  }
  return checked;
}

function trainDep(i: Item, defaultTz: string): number {
  return toInstant(i.startLocal, tzOf(i, false, defaultTz));
}

function saveRow(db: DB, pair: ConnectionPair, data: ConnectionData | null, now: number, next: number, error: string | null): void {
  db.prepare(
    `INSERT INTO train_connections (item_id, next_item_id, data, checked_at, next_check_at, error) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(item_id) DO UPDATE SET next_item_id = excluded.next_item_id, data = COALESCE(excluded.data, CASE WHEN train_connections.next_item_id = excluded.next_item_id THEN train_connections.data END),
       checked_at = excluded.checked_at, next_check_at = excluded.next_check_at, error = excluded.error`,
  ).run(pair.from.id, pair.to.id, data ? JSON.stringify(data) : null, new Date(now).toISOString(), next, error ? error.slice(0, 300) : null);
}

/** Live arrival of A at the transfer station and live departure of B. */
async function checkConnection(
  pair: ConnectionPair,
  cfg: ReturnType<typeof readTrainConfig>,
  dbReady: boolean,
  db: DB,
  defaultTz: string,
  fetchFn: FetchFn,
  now: number,
): Promise<ConnectionData | null> {
  const a = pair.from;
  const tzA = tzOf(a, true, defaultTz);
  const tzB = tzOf(pair.to, false, defaultTz);
  const arrPlanned = a.endLocal!.slice(0, 16);
  const depPlanned = pair.to.startLocal.slice(0, 16);
  const want = parseTrainNumber(a.details.trainNumber)!;

  let arrScheduled: string | null = arrPlanned;
  let arrRevised: string | null = null;
  let arrCancelled = false;
  let estimated = false;

  // 1. Arrival board of the transfer station (Deutsche Bahn only).
  const statusB = readTrainStatus(db, pair.to.id);
  let eva = statusB?.provider === 'db' && statusB.stationId ? statusB.stationId : null;
  if (!eva && dbReady) eva = (await findStation(pair.station, cfg, fetchFn))?.id ?? null;
  if (eva?.startsWith('80') && dbReady) {
    const board = await dbArrivals(cfg, eva, pair.arrAt - 30 * MIN, 210, fetchFn);
    const live = board ? parseDbBoard({ departures: board.arrivals, messages: board.messages }, want, arrPlanned, tzA, eva) : null;
    if (live) {
      arrScheduled = live.depScheduled ?? arrPlanned;
      arrRevised = live.depRevised ?? arrScheduled;
      arrCancelled = live.cancelled;
    }
  }
  // 2. Otherwise: planned arrival plus A's departure delay.
  if (!arrRevised) {
    const statusA = readTrainStatus(db, a.id);
    if (!statusA?.checkedAt || statusA.delayMinutes === null || statusA.delayMinutes === undefined) return null;
    arrRevised = addMin(arrPlanned, statusA.delayMinutes);
    arrCancelled = statusA.cancelled;
    estimated = true;
  }
  const depScheduled = statusB?.checkedAt ? (statusB.depScheduled ?? depPlanned) : depPlanned;
  const depRevised = statusB?.checkedAt ? (statusB.depRevised ?? depScheduled) : depPlanned;
  const minutes = Math.round((toInstant(depRevised, tzB) - toInstant(arrRevised, tzA)) / MIN);
  const plannedMinutes = Math.round((toInstant(depScheduled, tzB) - toInstant(arrScheduled ?? arrPlanned, tzA)) / MIN);
  return {
    station: pair.station,
    arrScheduled,
    arrRevised,
    arrDelay: arrScheduled ? Math.round((Date.parse(`${arrRevised}:00Z`) - Date.parse(`${arrScheduled}:00Z`)) / MIN) : null,
    estimated,
    arrCancelled,
    depScheduled,
    depRevised,
    nextCancelled: !!statusB?.cancelled,
    plannedMinutes,
    minutes,
    checkedAt: new Date(now).toISOString(),
    notified: {},
  };
}

// ENDE trainConnections.ts
