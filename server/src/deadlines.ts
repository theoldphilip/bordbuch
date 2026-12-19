/**
 * Deadlines and passport validity (1.7.0).
 *
 * Deadlines of a trip: payment due dates (open amounts, from the costs), free cancellation until (`details.cancelUntil`)
 * and book until (`details.bookBy`, e.g. shore excursions or a table). The AI reads the last two from booking documents
 * as details entries, people can type them in. Reminders go to owners and editors 7 days and 1 day before, at 09:00.
 *
 * Passport: each person can store only the expiry date of the passport (no number, no name). Many countries want it
 * valid for 6 months after the trip; the check warns early (from 120 days before the trip) and again in "ready?".
 */
import type { DB } from './db.ts';
import { computeCosts } from './costs.ts';
import { loadCruises, loadItems, loadTrip, type Cruise, type Item } from './model.ts';
import { deliverToUser, type Senders } from './push.ts';
import { readSettings } from './settings.ts';
import { toInstant } from './timeline.ts';

const DAY = 86_400_000;
export const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);
export const addMonths = (date: string, n: number) => {
  const d = new Date(`${date}T12:00:00Z`);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0, 12)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString().slice(0, 10);
};
const todayIn = (tz: string, now = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));

export type DeadlineKind = 'payment' | 'cancel' | 'bookBy';

export interface Deadline {
  kind: DeadlineKind;
  /** item or cruise id */
  id: string;
  title: string;
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM when the document names a time */
  time: string | null;
}

export const DEADLINE_LABEL: Record<DeadlineKind, string> = { payment: 'Zahlung fällig', cancel: 'kostenlos stornierbar bis', bookBy: 'buchen bis' };

/** "2027-03-01", "2027-03-01T18:00" → {date, time}; anything else → null. */
export function deadlineValue(v: unknown): { date: string; time: string | null } | null {
  if (typeof v !== 'string') return null;
  const m = v.trim().match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/);
  if (!m || Number.isNaN(Date.parse(`${m[1]}T00:00:00Z`))) return null;
  return { date: m[1]!, time: m[2] ?? null };
}

/** All deadlines of a trip, earliest first. Payments only while something is open. */
export function deadlinesOf(items: Item[], cruises: Cruise[]): Deadline[] {
  const out: Deadline[] = [];
  for (const e of computeCosts(items, cruises).due) if (e.dueDate) out.push({ kind: 'payment', id: e.id, title: e.title, date: e.dueDate, time: null });
  for (const i of items) {
    if (i.details.costNone === true) continue;
    for (const [key, kind] of [['cancelUntil', 'cancel'], ['bookBy', 'bookBy']] as const) {
      const v = deadlineValue(i.details[key]);
      if (v) out.push({ kind, id: i.id, title: i.title, date: v.date, time: v.time });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? '').localeCompare(b.time ?? ''));
}

export interface PassportCheck {
  level: 'error' | 'warning';
  /** what is missing, for the texts */
  needUntil: string;
  expiry: string;
}

/** Passport against the end of a trip: expired before the end = error, less than 6 months after it = warning. */
export function passportCheck(expiry: string | null | undefined, tripEnd: string | null): PassportCheck | null {
  if (!expiry || !tripEnd) return null;
  if (expiry < tripEnd) return { level: 'error', needUntil: tripEnd, expiry };
  const sixMonths = addMonths(tripEnd, 6);
  if (expiry < sixMonths) return { level: 'warning', needUntil: sixMonths, expiry };
  return null;
}

const de = (date: string) => `${date.slice(8, 10)}.${date.slice(5, 7)}.${date.slice(0, 4)}`;

export function passportText(c: PassportCheck): string {
  return c.level === 'error'
    ? `Dein Pass läuft am ${de(c.expiry)} ab, also vor dem Ende der Reise. Bitte rechtzeitig einen neuen beantragen.`
    : `Dein Pass läuft am ${de(c.expiry)} ab. Viele Länder verlangen, dass er bis 6 Monate nach der Reise gilt (bis ${de(c.needUntil)}). Bitte in der Einreise-Checkliste prüfen.`;
}

type Row = Record<string, any>;

/**
 * Daily at 09:00 (default time zone): deadline reminders 7 days and 1 day before, and the passport warning for trips
 * that start within 120 days. Each once per person (push_log). Returns the number of notifications.
 */
export async function runDeadlineTick({ db, defaultTz, senders }: { db: DB; defaultTz: string; senders: Senders }, now = Date.now()): Promise<number> {
  const today = todayIn(defaultTz, now);
  const fire = toInstant(`${today}T09:00`, defaultTz);
  if (now < fire || now > fire + 5 * 60_000) return 0;
  let sent = 0;
  const once = (userId: string, key: string) =>
    Number(db.prepare('INSERT OR IGNORE INTO push_log (user_id, key, sent_at) VALUES (?, ?, ?)').run(userId, key, new Date(now).toISOString()).changes) > 0;

  for (const { id: tripId } of db.prepare('SELECT id FROM trips').all() as Row[]) {
    const members = db.prepare('SELECT user_id, role FROM trip_members WHERE trip_id = ? AND archived_at IS NULL').all(tripId) as Row[];
    if (!members.length) continue;
    const items = loadItems(db, tripId);
    const cruises = loadCruises(db, tripId);
    const trip = loadTrip(db, tripId);

    const due = deadlinesOf(items, cruises).filter((d) => d.date === addDays(today, 7) || d.date === addDays(today, 1));
    for (const d of due) {
      const days = d.date === addDays(today, 1) ? 1 : 7;
      for (const m of members) {
        if (m.role === 'viewer') continue;
        const n = readSettings(db, m.user_id).notifications;
        if (!n.enabled || !n.deadlines) continue;
        if (!once(m.user_id, `deadline:${d.kind}:${d.id}:${d.date}:${days}`)) continue;
        const when = days === 1 ? 'morgen' : 'in einer Woche';
        const title =
          d.kind === 'payment' ? `💶 Zahlung ${when} fällig` : d.kind === 'cancel' ? `↩️ Kostenlos stornieren nur noch bis ${when}` : `📝 ${when === 'morgen' ? 'Morgen' : 'In einer Woche'} letzter Buchungstag`;
        await deliverToUser(db, senders, m.user_id, {
          title,
          body: `${trip.title}: ${d.title}, ${DEADLINE_LABEL[d.kind]} ${de(d.date)}${d.time ? ` ${d.time}` : ''}.`,
          url: `/trips/${tripId}`,
          tag: `deadline:${d.id}`,
        });
        sent++;
      }
    }

    // Passport: trips that start within 120 days and are not over.
    const dates = [...items.flatMap((i) => [i.startLocal.slice(0, 10), (i.endLocal ?? i.startLocal).slice(0, 10)]), ...cruises.flatMap((c) => c.days.map((x) => x.date))].sort();
    const start = trip.startDate ?? dates[0] ?? null;
    const end = trip.endDate ?? dates.at(-1) ?? null;
    if (!start || !end || end < today || start > addDays(today, 120)) continue;
    for (const m of members) {
      const s = readSettings(db, m.user_id);
      const check = passportCheck(s.passportExpiry, end);
      if (!check || !s.notifications.enabled || !s.notifications.deadlines) continue;
      if (!once(m.user_id, `passport:${tripId}:${check.expiry}:${check.level}`)) continue;
      await deliverToUser(db, senders, m.user_id, { title: `🛂 ${trip.title}: Pass prüfen`, body: passportText(check), url: `/trips/${tripId}`, tag: `passport:${tripId}` });
      sent++;
    }
  }
  return sent;
}
