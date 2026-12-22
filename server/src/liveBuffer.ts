/**
 * Live buffer of the journey (1.11.0): a train or flight is under way and something with a fixed time follows (flight,
 * train at another station, bus, ferry or "all aboard" of the ship). The server compares the live arrival with that time and
 * warns each member when the buffer shrinks below the needed time (with the personal time need) or is gone. A transfer
 * (taxi, shuttle) in between adds its duration. Train to train at the same station is handled by trainConnections.ts.
 */
import type { DB } from './db.ts';
import { readStatus } from './flightStatus.ts';
import { normalizeFlightNumber } from './flightdata.ts';
import { loadCruises, loadItems, type Cruise, type Item } from './model.ts';
import { deliverToUser, type Senders } from './push.ts';
import { TRANSPORT_TYPES } from './schemas.ts';
import { readSettings } from './settings.ts';
import { addMinutes, formatDuration, needOf, toInstant, type Need, type Pace } from './timeline.ts';
import { findConnections, trainArrival, type ConnectionLevel } from './trainConnections.ts';
import { minutesBetween, parseTrainNumber, readTrainStatus, type FetchFn } from './trainStatus.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
/** A smaller loss than this is no reason for a warning, even when the plan was short from the start. */
const SHRINK_MIN = 10;

export type TargetKind = 'flight' | 'train' | 'bus' | 'ferry' | 'ship';

export interface BufferPair {
  from: Item;
  kind: TargetKind;
  /** Item id, or cruise day id for the ship */
  targetId: string;
  to: Item | null;
  /** "LX 1726", "AIDAnova" */
  name: string;
  /** "Abflug", "Abfahrt", "Alle an Bord" */
  label: string;
  /** Planned local time and zone of the target */
  atLocal: string;
  atTz: string;
  plannedMinutes: number;
  /** Normal need without the ride in between */
  baseNeed: number;
  /** Taxi or shuttle in between, minutes */
  rideMinutes: number;
}

export interface BufferData {
  kind: TargetKind;
  targetId: string;
  name: string;
  label: string;
  arrRevised: string;
  arrDelay: number;
  estimated: boolean;
  /** Current local time of the target */
  target: string;
  plannedMinutes: number;
  minutes: number;
  rideMinutes: number;
  baseNeed: number;
  /** The train/flight itself or the next one is cancelled: there is a message of its own, no buffer is shown. */
  cancelled: boolean;
  checkedAt: string;
  notified: Record<string, ConnectionLevel>;
}

const hasTime = (v: string | null | undefined): v is string => !!v && /T\d{2}:\d{2}/.test(v);
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const tzOf = (i: Item, end: boolean, defaultTz: string) => (end ? (i.endTz ?? i.startTz) : i.startTz) ?? defaultTz;
const hhmm = (local: string) => local.slice(11, 16);
const addMin = (local: string, minutes: number) => new Date(Date.parse(`${local}:00Z`) + minutes * MIN).toISOString().slice(0, 16);
export const vehicleName = (i: Item) => text(i.type === 'flight' ? i.details.flightNumber : i.details.trainNumber) || i.title;

const live = (i: Item) => hasTime(i.endLocal) && (i.type === 'flight' ? !!normalizeFlightNumber(i.details.flightNumber) : i.type === 'train' && !!parseTrainNumber(i.details.trainNumber));

/** Normal minimum between arrival and the next step. */
function normalNeed(from: string, to: TargetKind): number {
  if (to === 'ship') return 2 * HOUR;
  if (to === 'flight') return from === 'flight' ? HOUR : 2 * HOUR;
  return from === 'flight' ? HOUR : 30 * MIN;
}

/** Each live train or flight with the next fixed time of the journey (within 8 h, the ship within 12 h). */
export function findBuffers(items: Item[], cruises: Cruise[], defaultTz: string): BufferPair[] {
  const moves = items
    .filter((i) => TRANSPORT_TYPES.includes(i.type) && !i.cruiseDayId && hasTime(i.startLocal))
    .map((i) => ({ i, dep: toInstant(i.startLocal, tzOf(i, false, defaultTz)) }))
    .sort((a, b) => a.dep - b.dep);
  const sameStation = new Set(findConnections(items, defaultTz).map((c) => c.from.id));
  const ships = cruises.flatMap((c) => {
    const d = c.days.find((x) => x.kind === 'embarkation') ?? c.days[0];
    const time = d ? (d.allAboard ?? (d.departure ? addMinutes(d.departure, -30) : null)) : null;
    if (!d || !time) return [];
    const tz = d.timezone ?? defaultTz;
    return [{ d, name: c.shipName, local: `${d.date}T${time}`, tz, at: toInstant(`${d.date}T${time}`, tz) }];
  });
  const out: BufferPair[] = [];
  moves.forEach(({ i: a, dep: aDep }, k) => {
    if (!live(a) || sameStation.has(a.id)) return;
    const arr = toInstant(a.endLocal!, tzOf(a, true, defaultTz));
    let ride = 0;
    let next: (typeof moves)[number] | null = null;
    for (const m of moves.slice(k + 1)) {
      if (m.i.type !== 'transfer') {
        next = m;
        break;
      }
      if (hasTime(m.i.endLocal)) ride += Math.max(0, Math.round((toInstant(m.i.endLocal, tzOf(m.i, true, defaultTz)) - m.dep) / MIN));
    }
    const base = { from: a, rideMinutes: ride };
    const ship = ships.filter((s) => s.at > aDep).sort((x, y) => x.at - y.at)[0];
    if (ship && (!next || ship.at <= next.dep)) {
      const planned = Math.round((ship.at - arr) / MIN);
      if (planned >= 0 && planned <= 12 * 60) {
        out.push({ ...base, kind: 'ship', targetId: ship.d.id, to: null, name: ship.name, label: 'Alle an Bord', atLocal: ship.local, atTz: ship.tz, plannedMinutes: planned, baseNeed: normalNeed(a.type, 'ship') });
      }
      return;
    }
    if (!next) return;
    const b = next.i;
    const planned = Math.round((next.dep - arr) / MIN);
    if (planned < 0 || planned > 8 * 60) return;
    if (a.type === 'flight' && b.type === 'flight' && text(a.details.to).toUpperCase() !== text(b.details.from).toUpperCase()) return;
    const kind = b.type as TargetKind;
    out.push({ ...base, kind, targetId: b.id, to: b, name: vehicleName(b), label: kind === 'flight' ? 'Abflug' : 'Abfahrt', atLocal: b.startLocal.slice(0, 16), atTz: tzOf(b, false, defaultTz), plannedMinutes: planned, baseNeed: normalNeed(a.type, kind) });
  });
  return out;
}

/** Needed time for one member: normal/personal time plus the ride in between (which does not get longer). */
export function bufferNeed(d: Pick<BufferData, 'baseNeed' | 'rideMinutes'>, pace?: Pace): Need {
  const n = needOf(d.baseNeed, pace);
  const ride = d.rideMinutes * MIN;
  return { normal: n.normal + ride, personal: n.personal + ride, used: n.used + ride };
}

export function bufferLevel(d: Pick<BufferData, 'minutes' | 'plannedMinutes' | 'rideMinutes'>, need: Need): ConnectionLevel {
  if (d.minutes < d.rideMinutes) return 'missed';
  return d.minutes * MIN < need.used && d.plannedMinutes - d.minutes >= SHRINK_MIN ? 'tight' : 'ok';
}

const needText = (n: Need) => (n.personal === n.normal ? formatDuration(n.normal) : `${formatDuration(n.normal)} normal, ${formatDuration(n.personal)} persönlich`);
const rank: Record<ConnectionLevel, number> = { ok: 0, tight: 1, missed: 2 };

/** Notification when the level got worse, or back to ok after a warning. */
export function bufferNotice(from: Item, d: BufferData, level: ConnectionLevel, before: ConnectionLevel, need: Need): { title: string; body: string } | null {
  if (level === before || (rank[level] < rank[before] && level !== 'ok')) return null;
  const arr = `${vehicleName(from)} kommt ${hhmm(d.arrRevised)} an${d.arrDelay > 0 ? ` (+${d.arrDelay} min)` : ''}${d.estimated ? ' (geschätzt aus der Abfahrt)' : ''}`;
  const target = `${d.label} ${d.name} (${hhmm(d.target)})`;
  if (level === 'missed') {
    const help = d.kind === 'ship' ? 'Bitte sofort die Reederei anrufen.' : d.kind === 'flight' ? 'Bitte bei der Airline melden.' : 'Bitte eine andere Verbindung suchen.';
    return { title: `❌ ${d.name} wird nicht erreicht`, body: `${arr}, ${target}${d.minutes >= 0 ? ` ist mit ${d.rideMinutes} min Transfer nicht zu schaffen` : ' ist dann vorbei'}. ${help}` };
  }
  const left = `Bis ${target} bleiben ${formatDuration(d.minutes * MIN)}`;
  if (level === 'tight') return { title: `⚠️ Puffer wird knapp: ${d.name}`, body: `${arr}. ${left} (nötig: ${needText(need)}${d.rideMinutes ? ', mit Transfer' : ''}).` };
  return { title: `✅ Puffer reicht wieder: ${d.name}`, body: `${arr}. ${left}.` };
}

type Row = Record<string, any>;

export function readBuffer(db: DB, itemId: string): BufferData | null {
  const row = db.prepare('SELECT data FROM live_buffers WHERE item_id = ?').get(itemId) as Row | undefined;
  try {
    return row ? JSON.parse(row.data) : null;
  } catch {
    return null;
  }
}

/** For the apps: {itemId: buffer} with the level for this user. Only pairs that still fit the plan. */
export function buffersForUser(db: DB, tripId: string, userId: string, defaultTz: string): Record<string, unknown> {
  const pace = readSettings(db, userId).pace as Pace;
  const out: Record<string, unknown> = {};
  for (const pair of findBuffers(loadItems(db, tripId), loadCruises(db, tripId), defaultTz)) {
    const d = readBuffer(db, pair.from.id);
    if (!d || d.targetId !== pair.targetId || d.cancelled) continue;
    const { notified: _n, baseNeed: _b, cancelled: _c, ...rest } = d;
    const need = bufferNeed(d, pace);
    out[pair.from.id] = { ...rest, level: bufferLevel(d, need), needMinutes: need.used / MIN, needNormalMinutes: need.normal / MIN };
  }
  return out;
}

/** Current arrival of a train or flight, or null when nothing is known yet. */
async function arrivalOf(a: Item, ctx: { db: DB; defaultTz: string; fetchFn: FetchFn }): Promise<{ scheduled: string; revised: string; cancelled: boolean; estimated: boolean } | null> {
  if (a.type === 'train') return trainArrival(a, text(a.details.to), null, ctx);
  const s = readStatus(ctx.db, a.id);
  if (!s?.checkedAt) return null;
  const scheduled = s.arrScheduled ?? a.endLocal!.slice(0, 16);
  if (s.arrRevised) return { scheduled, revised: s.arrRevised, cancelled: s.cancelled, estimated: false };
  if (s.delayMinutes === null && !s.cancelled) return null;
  return { scheduled, revised: addMin(scheduled, Math.max(0, s.delayMinutes ?? 0)), cancelled: s.cancelled, estimated: true };
}

/** One pass over all journeys under way. Returns the number of checks. */
export async function runBufferTick({ db, defaultTz, senders, fetchFn = fetch }: { db: DB; defaultTz: string; senders: Senders; fetchFn?: FetchFn }, now = Date.now()): Promise<number> {
  let checked = 0;
  for (const { id: tripId } of db.prepare("SELECT DISTINCT trip_id AS id FROM items WHERE type IN ('train', 'flight')").all() as Row[]) {
    for (const pair of findBuffers(loadItems(db, tripId), loadCruises(db, tripId), defaultTz)) {
      const a = pair.from;
      const dep = toInstant(a.startLocal, tzOf(a, false, defaultTz));
      const arr = toInstant(a.endLocal!, tzOf(a, true, defaultTz));
      // Flights: their status is read from the database only. Trains: arrival board, so from 3 h before arrival.
      const from = a.type === 'flight' ? dep - 6 * HOUR : Math.max(dep - 30 * MIN, arr - 3 * HOUR);
      const targetAt = toInstant(pair.atLocal, pair.atTz);
      if (now < from || now > targetAt + 20 * MIN) continue;
      const state = db.prepare('SELECT target_id, next_check_at FROM live_buffers WHERE item_id = ?').get(a.id) as Row | undefined;
      const known = state?.target_id === pair.targetId;
      if (known && Number(state!.next_check_at) > now) continue;
      const prev = known ? readBuffer(db, a.id) : null;
      // Arrived: nothing changes any more on this side.
      if (prev && toInstant(prev.arrRevised, tzOf(a, true, defaultTz)) < now - 30 * MIN) continue;
      checked++;
      let arrival: Awaited<ReturnType<typeof arrivalOf>> = null;
      try {
        arrival = await arrivalOf(a, { db, defaultTz, fetchFn });
      } catch {
        // Reported by the train/flight status itself; the next pass tries again.
      }
      if (!arrival) continue;
      const nextLive = pair.to?.type === 'flight' ? readStatus(db, pair.to.id) : pair.to?.type === 'train' ? readTrainStatus(db, pair.to.id) : null;
      const target = (nextLive?.checkedAt && nextLive.depRevised) || pair.atLocal;
      const data: BufferData = {
        kind: pair.kind,
        targetId: pair.targetId,
        name: pair.name,
        label: pair.label,
        arrRevised: arrival.revised,
        arrDelay: minutesBetween(arrival.scheduled, arrival.revised),
        estimated: arrival.estimated,
        target,
        plannedMinutes: pair.plannedMinutes,
        minutes: Math.round((toInstant(target, pair.atTz) - toInstant(arrival.revised, tzOf(a, true, defaultTz))) / MIN),
        rideMinutes: pair.rideMinutes,
        baseNeed: pair.baseNeed,
        cancelled: arrival.cancelled || !!nextLive?.cancelled,
        checkedAt: new Date(now).toISOString(),
        notified: { ...(prev?.notified ?? {}) },
      };
      if (!data.cancelled) {
        for (const { user_id: userId } of db.prepare('SELECT user_id FROM trip_members WHERE trip_id = ?').all(tripId) as Row[]) {
          const settings = readSettings(db, userId);
          const need = bufferNeed(data, settings.pace as Pace);
          const level = bufferLevel(data, need);
          const before = data.notified[userId] ?? 'ok';
          const notice = bufferNotice(a, data, level, before, need);
          if (level !== before && (notice || level !== 'ok')) data.notified[userId] = level;
          if (notice && settings.notifications.enabled && settings.notifications.flightStatus) {
            await deliverToUser(db, senders, userId, { ...notice, url: `/trips/${tripId}`, tag: `buffer:${a.id}` });
          }
        }
      }
      const wait = a.type === 'train' && arr - now > HOUR ? 15 * MIN : 5 * MIN;
      db.prepare(
        `INSERT INTO live_buffers (item_id, target_id, data, next_check_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(item_id) DO UPDATE SET target_id = excluded.target_id, data = excluded.data, next_check_at = excluded.next_check_at`,
      ).run(a.id, pair.targetId, JSON.stringify(data), now + wait);
    }
  }
  return checked;
}

// ENDE liveBuffer.ts
