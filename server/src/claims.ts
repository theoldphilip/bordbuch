/**
 * Compensation after a late arrival (1.11.0). Trains: 25 % of the fare from 60 min, 50 % from 120 min late at the
 * destination (EU 2021/782; the last train of a journey with transfers counts). Flights: EU 261/2004, from 3 h late at the
 * destination or cancelled, 250 to 600 EUR by distance. After the journey the editors get one reminder and the costs tab
 * lists the claim until somebody ticks it off. It is a hint, not a legal check: exceptions exist (e.g. weather).
 */
import type { DB } from './db.ts';
import { addMonths } from './deadlines.ts';
import { readStatus } from './flightStatus.ts';
import { vehicleName } from './liveBuffer.ts';
import { loadItems, type Item } from './model.ts';
import { deliverToUser, type Senders } from './push.ts';
import { readSettings } from './settings.ts';
import { toInstant } from './timeline.ts';
import { findConnections, readConnection, trainArrival, type ConnectionPair } from './trainConnections.ts';
import { minutesBetween, parseTrainNumber, readTrainStatus, type FetchFn } from './trainStatus.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;

export type ClaimStatus = 'open' | 'done' | 'dismissed';
export type ClaimReason = 'late' | 'cancelled' | 'missed';

export interface ClaimData {
  kind: 'train' | 'flight';
  reason: ClaimReason;
  /** Late at the destination, null when unknown (cancelled or missed transfer) */
  delayMinutes: number | null;
  estimated: boolean;
  /** Trains: 25 or 50, null when it depends on the actual arrival */
  percent: 25 | 50 | null;
}

const hasTime = (v: string | null | undefined): v is string => !!v && /T\d{2}:\d{2}/.test(v);
const endTz = (i: Item, defaultTz: string) => i.endTz ?? i.startTz ?? defaultTz;

export const trainPercent = (delay: number): 25 | 50 | null => (delay >= 120 ? 50 : delay >= 60 ? 25 : null);

/** Rough check whether European passenger rights can apply: departure or arrival in a European time zone. */
const NOT_EU261 = new Set(['Europe/Istanbul', 'Europe/Moscow', 'Europe/Minsk', 'Europe/Kiev', 'Europe/Kyiv', 'Europe/Belgrade', 'Europe/Sarajevo', 'Europe/Skopje', 'Europe/Podgorica', 'Europe/Tirane', 'Europe/Chisinau']);
export function mayBeEu261(item: Pick<Item, 'startTz' | 'endTz'>, defaultTz: string): boolean {
  const eu = (tz: string) => (tz.startsWith('Europe/') && !NOT_EU261.has(tz)) || ['Atlantic/Canary', 'Atlantic/Madeira', 'Atlantic/Azores', 'Atlantic/Reykjavik', 'Asia/Nicosia'].includes(tz);
  return eu(item.startTz ?? defaultTz) || eu(item.endTz ?? item.startTz ?? defaultTz);
}

const duration = (min: number) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`);

/** One sentence for the notification and the costs tab. */
export function claimText(c: ClaimData): string {
  const late = c.delayMinutes !== null ? `${duration(c.delayMinutes)} später am Ziel${c.estimated ? ' (geschätzt)' : ''}` : c.reason === 'cancelled' ? (c.kind === 'flight' ? 'Flug annulliert' : 'Zug ausgefallen') : 'Anschluss verpasst';
  if (c.kind === 'flight') {
    return c.reason === 'cancelled'
      ? `${late}. Bei Annullierung weniger als 14 Tage vorher stehen dir oft 250 bis 600 € je Person zu, außer bei außergewöhnlichen Umständen. Antrag bei der Airline.`
      : `${late}. Ab 3 h stehen dir oft 250 bis 600 € je Person zu, außer bei außergewöhnlichen Umständen. Antrag bei der Airline.`;
  }
  return c.percent
    ? `${late}. Dafür gibt es ${c.percent} % des Fahrpreises zurück (Fahrgastrechte, Antrag bei der Bahn innerhalb von 3 Monaten).`
    : `${late}. Warst du am Ziel mindestens 60 min später, gibt es 25 %, ab 120 min 50 % des Fahrpreises zurück (Fahrgastrechte, Antrag bei der Bahn innerhalb von 3 Monaten).`;
}

type Row = Record<string, any>;
interface Watch {
  delayMinutes: number | null;
  revised: string | null;
  estimated: boolean;
}

function save(db: DB, itemId: string, status: string, data: unknown, next: number): void {
  db.prepare(
    `INSERT INTO claims (item_id, status, data, next_check_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(item_id) DO UPDATE SET status = excluded.status, data = excluded.data, next_check_at = excluded.next_check_at`,
  ).run(itemId, status, JSON.stringify(data), next);
}

/** A transfer on the way to this train was missed, or a train of the chain was cancelled. */
function brokenChain(db: DB, last: Item, pairs: ConnectionPair[]): ClaimReason | null {
  if (readTrainStatus(db, last.id)?.cancelled) return 'cancelled';
  for (let to = last; ; ) {
    const pair = pairs.find((p) => p.to.id === to.id);
    if (!pair) return null;
    if (readTrainStatus(db, pair.from.id)?.cancelled) return 'cancelled';
    const c = readConnection(db, pair.from.id);
    if (c?.nextItemId === to.id && c.minutes < 0) return 'missed';
    to = pair.from;
  }
}

/** One pass: watches arrivals and creates claims. Returns the number of new claims. */
export async function runClaimTick({ db, defaultTz, senders, fetchFn = fetch }: { db: DB; defaultTz: string; senders: Senders; fetchFn?: FetchFn }, now = Date.now()): Promise<number> {
  let made = 0;
  const open = async (item: Item, claim: ClaimData) => {
    save(db, item.id, 'open', claim, 0);
    made++;
    for (const { user_id: userId } of db.prepare("SELECT user_id FROM trip_members WHERE trip_id = ? AND role <> 'viewer'").all(item.tripId) as Row[]) {
      const n = readSettings(db, userId).notifications;
      if (!n.enabled || !n.flightStatus) continue;
      await deliverToUser(db, senders, userId, { title: `💶 Entschädigung möglich: ${vehicleName(item)}`, body: `${claimText(claim)} Unter „Kosten“ abhaken, wenn erledigt.`, url: `/trips/${item.tripId}`, tag: `claim:${item.id}` });
    }
  };

  for (const { id: tripId } of db.prepare("SELECT DISTINCT trip_id AS id FROM items WHERE type IN ('train', 'flight')").all() as Row[]) {
    const items = loadItems(db, tripId);
    const pairs = findConnections(items, defaultTz);
    for (const item of items) {
      if ((item.type !== 'train' && item.type !== 'flight') || !hasTime(item.endLocal)) continue;
      const tz = endTz(item, defaultTz);
      const arr = toInstant(item.endLocal, tz);
      if (now < arr - 10 * MIN || now > arr + 30 * HOUR) continue;
      const row = db.prepare('SELECT status, data, next_check_at FROM claims WHERE item_id = ?').get(item.id) as Row | undefined;
      if (row && (row.status !== 'watch' || Number(row.next_check_at) > now)) continue;

      if (item.type === 'flight') {
        const s = readStatus(db, item.id);
        if (!s?.checkedAt) continue;
        const scheduled = s.arrScheduled ?? item.endLocal.slice(0, 16);
        const revised = s.arrRevised ?? scheduled;
        if (now < Math.max(arr, toInstant(revised, tz)) + 45 * MIN) continue;
        const delay = minutesBetween(scheduled, revised);
        if (!mayBeEu261(item, defaultTz) || (!s.cancelled && delay < 180)) save(db, item.id, 'none', {}, 0);
        else await open(item, { kind: 'flight', reason: s.cancelled ? 'cancelled' : 'late', delayMinutes: s.cancelled ? null : delay, estimated: false, percent: null });
        continue;
      }

      // Trains: only the last one of a journey with transfers, its arrival is what counts.
      if (!parseTrainNumber(item.details.trainNumber) || pairs.some((p) => p.from.id === item.id)) continue;
      let w: Watch = row ? JSON.parse(row.data) : { delayMinutes: null, revised: null, estimated: false };
      try {
        const a = await trainArrival(item, String(item.details.to ?? '').trim(), null, { db, defaultTz, fetchFn });
        // A real arrival is not replaced by an estimate once the train has left the board.
        if (a && !(a.estimated && w.revised && !w.estimated)) w = { delayMinutes: minutesBetween(a.scheduled, a.revised), revised: a.revised, estimated: a.estimated };
      } catch {
        // Next pass tries again.
      }
      const arrived = (w.revised ? toInstant(w.revised, tz) : arr + 2 * HOUR) + 15 * MIN;
      if (now < arrived) {
        save(db, item.id, 'watch', w, Math.min(arrived, now + 15 * MIN));
        continue;
      }
      const broken = brokenChain(db, item, pairs);
      const percent = trainPercent(w.delayMinutes ?? 0);
      if (broken) await open(item, { kind: 'train', reason: broken, delayMinutes: null, estimated: false, percent: null });
      else if (percent) await open(item, { kind: 'train', reason: 'late', delayMinutes: w.delayMinutes, estimated: w.estimated, percent });
      else save(db, item.id, 'none', {}, 0);
    }
  }
  return made;
}

/** Claims of a trip for the costs tab: open ones first, then done; dismissed ones are not listed. */
export function claimsOf(db: DB, items: Item[]): unknown[] {
  const out: { itemId: string; status: ClaimStatus; date: string }[] = [];
  for (const i of items) {
    const row = db.prepare("SELECT status, data FROM claims WHERE item_id = ? AND status IN ('open', 'done')").get(i.id) as Row | undefined;
    if (!row) continue;
    const data = JSON.parse(row.data) as ClaimData;
    const date = (i.endLocal ?? i.startLocal).slice(0, 10);
    out.push({ itemId: i.id, status: row.status, date, ...{ title: i.title, name: vehicleName(i), ...data, text: claimText(data), deadline: data.kind === 'train' ? addMonths(date, 3) : null } });
  }
  return out.sort((a, b) => Number(a.status === 'done') - Number(b.status === 'done') || a.date.localeCompare(b.date));
}

/** Tick off, reopen or drop a claim. false = there is none for this entry. */
export function setClaimStatus(db: DB, itemId: string, status: ClaimStatus): boolean {
  return Number(db.prepare("UPDATE claims SET status = ? WHERE item_id = ? AND status IN ('open', 'done', 'dismissed')").run(status, itemId).changes) > 0;
}

// ENDE claims.ts
