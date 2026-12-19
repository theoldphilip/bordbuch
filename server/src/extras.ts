/**
 * Helpers around a trip that read from many tables: "ready for the trip?" check, cost interview, search over all trips,
 * copy a trip as template, statistics, emergency page and the printable review (HTML). Pure reads, except copyTrip.
 */
import type { DB } from './db.ts';
import { computeCosts, PRICED_TYPES } from './costs.ts';
import { DEADLINE_LABEL, deadlinesOf, passportCheck, passportText } from './deadlines.ts';
import { entryPlaces, entryStale, readEntry } from './routes/entry.ts';
import { loadCruises, loadItems, loadMembers, loadTrip, type Cruise, type Item } from './model.ts';
import { placeInfo } from './place.ts';
import type { Info } from './schemas.ts';
import { buildTimeline, shipOffsetText, shipTime, toInstant, warningKey, type Pace } from './timeline.ts';
import { newId, nowIso } from './util.ts';

type Row = Record<string, any>;
const DAY = 86_400_000;
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DAY);

/** First and last date of a trip: its own dates, else the earliest/latest entry or cruise day. */
export function tripSpan(db: DB, tripId: string): { start: string | null; end: string | null } {
  const trip = loadTrip(db, tripId);
  const dates: string[] = [];
  for (const i of loadItems(db, tripId)) dates.push(i.startLocal.slice(0, 10), (i.endLocal ?? i.startLocal).slice(0, 10));
  for (const c of loadCruises(db, tripId)) for (const d of c.days) dates.push(d.date);
  dates.sort();
  return { start: trip.startDate ?? dates[0] ?? null, end: trip.endDate ?? dates.at(-1) ?? null };
}

// ---------- ready for the trip? ----------

export interface ReadinessPoint {
  code: string;
  level: 'error' | 'warning' | 'info';
  title: string;
  text: string;
  count: number;
  /** Where the app should go: timeline, costs, interview, docs, packing, review, cruise */
  target: string;
}

export function readiness(db: DB, tripId: string, opts: { defaultTz: string; pace?: Pace; today: string; aiReview: boolean; entry?: { nationality: string | null; available: boolean }; passportExpiry?: string | null }): { start: string | null; daysLeft: number | null; points: ReadinessPoint[] } {
  const items = loadItems(db, tripId);
  const cruises = loadCruises(db, tripId);
  const { start, end } = tripSpan(db, tripId);
  const points: ReadinessPoint[] = [];
  const add = (p: ReadinessPoint) => p.count > 0 && points.push(p);

  const tl = buildTimeline(cruises, items, opts.defaultTz, opts.pace);
  const acked = new Set((db.prepare('SELECT key FROM warning_acks WHERE trip_id = ?').all(tripId) as Row[]).map((r) => r.key));
  const open = tl.warnings.filter((w) => w.level !== 'info' && !acked.has(warningKey(w)));
  add({ code: 'warnings_error', level: 'error', title: 'Kritische Hinweise', text: 'Der Puffer-Check meldet Probleme, die nicht quittiert sind.', count: open.filter((w) => w.level === 'error').length, target: 'timeline' });
  add({ code: 'warnings', level: 'warning', title: 'Knappe Zeiten', text: 'Hinweise des Puffer-Checks ansehen und quittieren oder beheben.', count: open.filter((w) => w.level === 'warning').length, target: 'timeline' });

  const costs = computeCosts(items, cruises);
  const overdue = costs.due.filter((e) => e.dueDate && e.dueDate < opts.today);
  const soon = costs.due.filter((e) => e.dueDate && e.dueDate >= opts.today && e.dueDate <= addDays(opts.today, 14));
  add({ code: 'payments_overdue', level: 'error', title: 'Zahlung überfällig', text: overdue.map((e) => `${e.title} (fällig ${e.dueDate})`).join(', '), count: overdue.length, target: 'costs' });
  add({ code: 'payments_soon', level: 'warning', title: 'Zahlung bald fällig', text: soon.map((e) => `${e.title} (bis ${e.dueDate})`).join(', '), count: soon.length, target: 'costs' });
  // Deadlines (1.7.0): free cancellation and booking deadlines within the next 14 days.
  const near = deadlinesOf(items, cruises).filter((d) => d.kind !== 'payment' && d.date >= opts.today && d.date <= addDays(opts.today, 14));
  add({ code: 'deadlines_soon', level: 'warning', title: 'Fristen bald', text: near.map((d) => `${d.title} (${DEADLINE_LABEL[d.kind]} ${d.date}${d.time ? ` ${d.time}` : ''})`).join(', '), count: near.length, target: 'timeline' });
  // Passport (1.7.0): only the expiry date of the asking person.
  const pass = end && end >= opts.today ? passportCheck(opts.passportExpiry, end) : null;
  if (pass) add({ code: 'passport', level: pass.level, title: pass.level === 'error' ? 'Pass läuft vor Reiseende ab' : 'Pass läuft bald ab', text: passportText(pass), count: 1, target: 'entry' });
  const interview = costInterview(items, cruises);
  add({ code: 'costs_missing', level: 'info', title: 'Kosten unvollständig', text: 'Preise, Währung oder Zahlungsstand fehlen. Das Kosten-Interview fragt sie nacheinander ab.', count: interview.length, target: 'interview' });

  const docs = db.prepare("SELECT analysis_status FROM attachments WHERE trip_id = ? AND analysis_status IN ('done', 'failed')").all(tripId) as Row[];
  add({ code: 'docs_review', level: 'warning', title: 'Vorschläge warten', text: 'Gelesene Dokumente sind noch nicht übernommen.', count: docs.filter((d) => d.analysis_status === 'done').length, target: 'docs' });
  add({ code: 'docs_failed', level: 'info', title: 'Dokument nicht gelesen', text: 'Erneut lesen lassen oder von Hand eintragen.', count: docs.filter((d) => d.analysis_status === 'failed').length, target: 'docs' });

  const flights = items.filter((i) => i.type === 'flight');
  add({ code: 'flight_number', level: 'info', title: 'Flug ohne Flugnummer', text: 'Ohne Flugnummer gibt es keinen Live-Flugstatus.', count: flights.filter((f) => !String(f.details.flightNumber ?? '').trim()).length, target: 'timeline' });
  add({ code: 'flight_time', level: 'warning', title: 'Flug ohne Uhrzeit', text: 'Ohne Uhrzeit keine Erinnerung und kein Check-in-Hinweis.', count: flights.filter((f) => !/T\d{2}:\d{2}/.test(f.startLocal)).length, target: 'timeline' });
  const portDays = cruises.flatMap((c) => c.days.filter((d) => d.kind === 'port'));
  add({ code: 'all_aboard', level: 'warning', title: 'Hafentag ohne „Alle an Bord“', text: portDays.filter((d) => !d.allAboard && !d.departure).map((d) => d.portName ?? d.date).join(', '), count: portDays.filter((d) => !d.allAboard && !d.departure).length, target: 'cruise' });

  const daysLeft = start ? daysBetween(opts.today, start) : null;
  const packing = db.prepare('SELECT checked FROM packing_items WHERE trip_id = ?').all(tripId) as Row[];
  if (packing.length === 0 && daysLeft !== null && daysLeft <= 14) add({ code: 'packing_empty', level: 'info', title: 'Noch keine Packliste', text: 'Vorlage oder Vorschläge der KI nutzen.', count: 1, target: 'packing' });
  if (packing.length > 0 && daysLeft !== null && daysLeft <= 3) add({ code: 'packing_open', level: 'warning', title: 'Noch nicht gepackt', text: `${packing.filter((p) => p.checked).length} von ${packing.length} gepackt.`, count: packing.filter((p) => !p.checked).length, target: 'packing' });

  if (opts.aiReview && items.length + cruises.length > 0) {
    const r = db.prepare('SELECT data FROM trip_reviews WHERE trip_id = ?').get(tripId) as Row | undefined;
    const data = r ? JSON.parse(r.data) : null;
    const trip = loadTrip(db, tripId);
    if (!data || data.status !== 'done' || data.basedOn !== trip.updatedAt) {
      add({ code: 'review', level: 'info', title: data ? 'Reise-Prüfung veraltet' : 'Reise noch nicht geprüft', text: 'Die KI sieht die ganze Reise auf Lücken durch.', count: 1, target: 'review' });
    }
  }
  // Entry requirements (1.6.0): the checklist of the person's nationality, or a reminder to make it.
  if (opts.entry?.nationality && (daysLeft === null || daysLeft >= 0)) {
    const check = readEntry(db, tripId, opts.entry.nationality);
    if (check?.status === 'done' && !entryStale(db, tripId, check)) {
      add({ code: 'entry', level: 'info', title: 'Einreise-Checkliste', text: check.points.map((p) => `${p.country}: ${p.title}`).join(' · ') || (check.summary ?? ''), count: check.points.length, target: 'entry' });
    } else if (opts.entry.available && entryPlaces(db, tripId).length > 0) {
      add({ code: 'entry_missing', level: 'info', title: check ? 'Einreise-Prüfung veraltet' : 'Einreise noch nicht geprüft', text: `Pass, Visum und Einreiseregeln für ${opts.entry.nationality} prüfen lassen.`, count: 1, target: 'entry' });
    }
  }
  const order = { error: 0, warning: 1, info: 2 } as const;
  return { start, daysLeft, points: points.sort((a, b) => order[a.level] - order[b.level]) };
}

// ---------- cost interview ----------

export interface CostQuestion {
  target: 'item' | 'cruise';
  id: string;
  type: string;
  title: string;
  date: string | null;
  /** What is missing: cost, currency, paymentStatus, dueDate */
  missing: ('cost' | 'currency' | 'paymentStatus' | 'dueDate')[];
  current: { cost: number | null; currency: string | null; paymentStatus: string | null; paidAmount: number | null; dueDate: string | null };
  provider: string | null;
  confirmation: string | null;
}

/** Bookable entries and cruises with missing cost data, in date order. Entries marked "included" (details.costIncluded) or "no cost / did not take place" (details.costNone) are left out. */
export function costInterview(items: Item[], cruises: Cruise[]): CostQuestion[] {
  const q: CostQuestion[] = [];
  const check = (target: 'item' | 'cruise', id: string, type: string, title: string, date: string | null, v: CostQuestion['current'], provider: string | null, confirmation: string | null) => {
    const missing: CostQuestion['missing'] = [];
    if (v.cost === null || v.cost === undefined) missing.push('cost', 'currency', 'paymentStatus');
    else {
      if (!v.currency) missing.push('currency');
      if (!v.paymentStatus) missing.push('paymentStatus');
      else if ((v.paymentStatus === 'open' || v.paymentStatus === 'deposit') && !v.dueDate) missing.push('dueDate');
    }
    if (missing.length) q.push({ target, id, type, title, date, missing, current: v, provider, confirmation });
  };
  for (const c of cruises) {
    check('cruise', c.id, 'cruise', c.shipName, c.days[0]?.date ?? null, { cost: c.cost ?? null, currency: c.currency ?? null, paymentStatus: c.paymentStatus ?? null, paidAmount: c.paidAmount ?? null, dueDate: c.dueDate ?? null }, c.cruiseLine ?? null, c.bookingRef ?? null);
  }
  for (const i of items) {
    if (!PRICED_TYPES.includes(i.type as any) || i.details?.costIncluded || i.details?.costNone) continue;
    check('item', i.id, i.type, i.title, i.startLocal.slice(0, 10), { cost: i.cost, currency: i.currency, paymentStatus: i.paymentStatus ?? null, paidAmount: i.paidAmount ?? null, dueDate: i.dueDate ?? null }, i.provider, i.confirmation);
  }
  return q.sort((a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999'));
}

// ---------- search ----------

export interface SearchHit {
  tripId: string;
  tripTitle: string;
  archived: boolean;
  kind: 'trip' | 'item' | 'cruise' | 'day' | 'document' | 'packing';
  id: string;
  title: string;
  /** Where the text was found, shortened */
  snippet: string;
  date: string | null;
}

export function search(db: DB, userId: string, query: string): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  const like = `%${q.replace(/[%_]/g, (c) => `\\${c}`)}%`;
  const trips = new Map((db.prepare('SELECT t.id, t.title, m.archived_at FROM trips t JOIN trip_members m ON m.trip_id = t.id WHERE m.user_id = ?').all(userId) as Row[]).map((r) => [r.id, r]));
  const ids = [...trips.keys()];
  if (!ids.length) return [];
  const ph = ids.map(() => '?').join(',');
  const hits: SearchHit[] = [];
  const snippet = (...fields: unknown[]) => {
    for (const f of fields) {
      const s = typeof f === 'string' ? f : f && typeof f === 'object' ? Object.values(f).filter((v) => typeof v === 'string').join(' · ') : '';
      const at = s.toLowerCase().indexOf(q);
      if (at >= 0) return `${at > 30 ? '…' : ''}${s.slice(Math.max(0, at - 30), at + q.length + 50)}${at + q.length + 50 < s.length ? '…' : ''}`;
    }
    return '';
  };
  const hit = (tripId: string, kind: SearchHit['kind'], id: string, title: string, snip: string, date: string | null) => {
    const t = trips.get(tripId)!;
    hits.push({ tripId, tripTitle: t.title, archived: !!t.archived_at, kind, id, title, snippet: snip, date });
  };
  for (const r of db.prepare(`SELECT * FROM trips WHERE id IN (${ph}) AND (lower(title) LIKE ? ESCAPE '\\' OR lower(coalesce(notes,'')) LIKE ? ESCAPE '\\')`).all(...ids, like, like) as Row[]) {
    hit(r.id, 'trip', r.id, r.title, snippet(r.title, r.notes), r.start_date ?? null);
  }
  for (const r of db.prepare(
    `SELECT * FROM items WHERE trip_id IN (${ph}) AND lower(title || ' ' || coalesce(location,'') || ' ' || coalesce(provider,'') || ' ' || coalesce(confirmation,'') || ' ' || coalesce(notes,'') || ' ' || details || ' ' || coalesce(infos,'')) LIKE ? ESCAPE '\\'`,
  ).all(...ids, like) as Row[]) {
    hit(r.trip_id, 'item', r.id, r.title, snippet(r.title, r.location, r.provider, r.confirmation, r.notes, JSON.parse(r.details || '{}'), (JSON.parse(r.infos || '[]') as Info[]).map((i) => `${i.label} ${i.value}`).join(' · ')), r.start_local.slice(0, 10));
  }
  for (const r of db.prepare(`SELECT * FROM cruises WHERE trip_id IN (${ph}) AND lower(ship_name || ' ' || coalesce(cruise_line,'') || ' ' || coalesce(cabin,'') || ' ' || coalesce(booking_ref,'') || ' ' || coalesce(notes,'')) LIKE ? ESCAPE '\\'`).all(...ids, like) as Row[]) {
    hit(r.trip_id, 'cruise', r.id, r.ship_name, snippet(r.ship_name, r.cruise_line, r.cabin ? `Kabine ${r.cabin}` : null, r.booking_ref, r.notes), null);
  }
  for (const r of db.prepare(`SELECT d.*, c.trip_id FROM cruise_days d JOIN cruises c ON c.id = d.cruise_id WHERE c.trip_id IN (${ph}) AND lower(coalesce(d.port_name,'') || ' ' || coalesce(d.country,'') || ' ' || coalesce(d.notes,'')) LIKE ? ESCAPE '\\'`).all(...ids, like) as Row[]) {
    hit(r.trip_id, 'day', r.id, r.port_name ?? r.date, snippet(r.port_name, r.country, r.notes), r.date);
  }
  for (const r of db.prepare(`SELECT * FROM attachments WHERE trip_id IN (${ph}) AND lower(filename) LIKE ? ESCAPE '\\'`).all(...ids, like) as Row[]) {
    hit(r.trip_id, 'document', r.id, r.filename, r.filename, r.created_at.slice(0, 10));
  }
  for (const r of db.prepare(`SELECT * FROM packing_items WHERE trip_id IN (${ph}) AND lower(text) LIKE ? ESCAPE '\\'`).all(...ids, like) as Row[]) {
    hit(r.trip_id, 'packing', r.id, r.text, r.text, null);
  }
  return hits.sort((a, b) => Number(a.archived) - Number(b.archived) || (b.date ?? '').localeCompare(a.date ?? '')).slice(0, 60);
}

// ---------- copy as template ----------

/** Place fields and personal booking data that do not carry over to a new trip. */
const DROP_DETAILS = new Set(['terminal', 'checkinDesk', 'gate', 'baggageBelt', 'platform', 'desk', 'seat', 'room', 'paymentStatus', 'paidAmount', 'dueDate']);
const shiftLocal = (local: string | null, days: number) => (local ? `${addDays(local.slice(0, 10), days)}${local.slice(10)}` : null);

/** Copies a trip with all dates moved so that it starts on `startDate`. Prices, payments, booking numbers, documents and members stay behind. */
export function copyTrip(db: DB, tripId: string, userId: string, opts: { title: string; startDate: string; packing: boolean }): string {
  const src = loadTrip(db, tripId);
  const span = tripSpan(db, tripId);
  const shift = span.start ? daysBetween(span.start, opts.startDate) : 0;
  const id = newId();
  const now = nowIso();
  db.prepare('INSERT INTO trips (id, title, kind, start_date, end_date, notes, color, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    id, opts.title, src.kind, src.startDate ? addDays(src.startDate, shift) : opts.startDate, src.endDate ? addDays(src.endDate, shift) : null, src.notes, src.color, userId, now, now,
  );
  db.prepare("INSERT INTO trip_members (trip_id, user_id, role) VALUES (?, ?, 'owner')").run(id, userId);
  const dayMap = new Map<string, string>();
  for (const c of loadCruises(db, tripId)) {
    const cid = newId();
    db.prepare(`INSERT INTO cruises (id, trip_id, ship_name, cruise_line, cabin, booking_ref, notes, infos, cost, currency, payment_status, paid_amount, due_date, created_at, updated_at)
      VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, NULL, NULL, NULL, NULL, NULL, ?, ?)`).run(cid, id, c.shipName, c.cruiseLine, c.notes, JSON.stringify(c.infos), now, now);
    for (const d of c.days) {
      const did = newId();
      dayMap.set(d.id, did);
      db.prepare(`INSERT INTO cruise_days (id, cruise_id, date, kind, port_name, country, timezone, arrival, departure, all_aboard, tender, ship_offset, notes, infos)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(did, cid, addDays(d.date, shift), d.kind, d.portName, d.country, d.timezone, d.arrival, d.departure, d.allAboard, d.tender ? 1 : 0, d.shipOffset ?? null, d.notes, JSON.stringify(d.infos));
    }
  }
  for (const i of loadItems(db, tripId)) {
    const details = Object.fromEntries(Object.entries(i.details).filter(([k]) => !DROP_DETAILS.has(k)));
    db.prepare(`INSERT INTO items (id, trip_id, type, title, start_local, start_tz, end_local, end_tz, location, confirmation, provider, cost, currency, payment_status, paid_amount, due_date, notes, details, cruise_day_id, infos, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?, NULL, NULL, NULL, ?, ?, ?, ?, ?, ?)`).run(
      newId(), id, i.type, i.title, shiftLocal(i.startLocal, shift), i.startTz, shiftLocal(i.endLocal, shift), i.endTz, i.location, i.provider, i.currency, i.notes, JSON.stringify(details), i.cruiseDayId ? dayMap.get(i.cruiseDayId) ?? null : null, JSON.stringify(i.infos), now, now,
    );
  }
  if (opts.packing) {
    for (const p of db.prepare('SELECT * FROM packing_items WHERE trip_id = ? ORDER BY sort').all(tripId) as Row[]) {
      db.prepare('INSERT INTO packing_items (id, trip_id, text, category, assignee, sort, created_at) VALUES (?, ?, ?, ?, NULL, ?, ?)').run(newId(), id, p.text, p.category, p.sort, now);
    }
  }
  return id;
}

// ---------- statistics ----------

export function statistics(db: DB, userId: string): Record<string, unknown> {
  const tripRows = db.prepare('SELECT t.id, t.kind FROM trips t JOIN trip_members m ON m.trip_id = t.id WHERE m.user_id = ?').all(userId) as Row[];
  const ports = new Map<string, number>();
  const countries = new Set<string>();
  const byYear = new Map<string, { year: string; trips: number; nights: number; costs: Record<string, number> }>();
  let nights = 0, cruiseNights = 0, seaDays = 0, flights = 0, trains = 0, hotelNights = 0;
  const kinds: Record<string, number> = { cruise: 0, city: 0, roundtrip: 0 };
  for (const t of tripRows) {
    const span = tripSpan(db, t.id);
    kinds[t.kind] = (kinds[t.kind] ?? 0) + 1;
    const n = span.start && span.end ? Math.max(0, daysBetween(span.start, span.end)) : 0;
    nights += n;
    const year = span.start?.slice(0, 4) ?? '?';
    const y = byYear.get(year) ?? { year, trips: 0, nights: 0, costs: {} };
    y.trips++;
    y.nights += n;
    const items = loadItems(db, t.id);
    const cruises = loadCruises(db, t.id);
    for (const c of computeCosts(items, cruises).currencies) y.costs[c.currency] = Math.round(((y.costs[c.currency] ?? 0) + c.total) * 100) / 100;
    byYear.set(year, y);
    for (const c of cruises) {
      cruiseNights += Math.max(0, c.days.length - 1);
      for (const d of c.days) {
        if (d.kind === 'sea') seaDays++;
        else if (d.portName) ports.set(d.portName, (ports.get(d.portName) ?? 0) + 1);
        if (d.country) countries.add(d.country);
      }
    }
    for (const i of items) {
      if (i.type === 'flight') flights++;
      if (i.type === 'train') trains++;
      if (i.type === 'hotel' && i.endLocal) hotelNights += Math.max(0, daysBetween(i.startLocal.slice(0, 10), i.endLocal.slice(0, 10)));
      if (i.type === 'stop' && typeof i.details.country === 'string' && i.details.country) countries.add(i.details.country);
    }
  }
  return {
    trips: tripRows.length,
    kinds,
    nights,
    cruiseNights,
    seaDays,
    hotelNights,
    flights,
    trains,
    ports: ports.size,
    countries: [...countries].sort(),
    topPorts: [...ports.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10).map(([name, visits]) => ({ name, visits })),
    byYear: [...byYear.values()].sort((a, b) => b.year.localeCompare(a.year)),
  };
}

// ---------- emergency page ----------

export function emergencyInfo(db: DB, tripId: string): { ships: Record<string, unknown>[]; sections: { title: string; subtitle: string | null; infos: Info[] }[]; bookings: { title: string; provider: string | null; confirmation: string }[] } {
  const items = loadItems(db, tripId);
  const cruises = loadCruises(db, tripId);
  const pick = (infos: Info[]) => infos.filter((i) => i.kind === 'emergency' || i.kind === 'phone').sort((a, b) => Number(b.kind === 'emergency') - Number(a.kind === 'emergency'));
  const sections: { title: string; subtitle: string | null; infos: Info[] }[] = [];
  for (const c of cruises) {
    if (pick(c.infos).length) sections.push({ title: c.shipName, subtitle: 'Schiff und Reederei', infos: pick(c.infos) });
    for (const d of c.days) if (pick(d.infos).length) sections.push({ title: d.portName ?? d.date, subtitle: d.date, infos: pick(d.infos) });
  }
  for (const i of items) if (pick(i.infos).length) sections.push({ title: i.title, subtitle: i.startLocal.slice(0, 10), infos: pick(i.infos) });
  return {
    ships: cruises.map((c) => ({ shipName: c.shipName, cruiseLine: c.cruiseLine, cabin: c.cabin, bookingRef: c.bookingRef })),
    sections,
    bookings: items.filter((i) => i.confirmation).map((i) => ({ title: i.title, provider: i.provider, confirmation: i.confirmation! })),
  };
}

// ---------- printable review ----------

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const fmtDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('de-CH', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const DAY_KIND: Record<string, string> = { embarkation: 'Einschiffung', port: 'Hafentag', sea: 'Seetag', disembarkation: 'Ausschiffung' };

/** A self-contained HTML page of a trip for printing or saving as PDF ("Rückblick"). */
export function reportHtml(db: DB, tripId: string, defaultTz: string): string {
  const trip = loadTrip(db, tripId);
  const items = loadItems(db, tripId);
  const cruises = loadCruises(db, tripId);
  const members = loadMembers(db, tripId);
  const span = tripSpan(db, tripId);
  const tl = buildTimeline(cruises, items, defaultTz);
  const costs = computeCosts(items, cruises);
  const kind = { cruise: 'Kreuzfahrt', city: 'Städtetrip / Urlaub', roundtrip: 'Rundreise' }[trip.kind];
  const nights = span.start && span.end ? daysBetween(span.start, span.end) : null;
  const ports = new Set(cruises.flatMap((c) => c.days.filter((d) => d.kind !== 'sea' && d.portName).map((d) => d.portName)));

  const days = tl.phases
    .flatMap((p) => p.days)
    .map((d: any) => {
      const cd = d.cruiseDay;
      const rows = (d.entries as any[]).map((e) => {
        const it: Item = e.item;
        const where = e.role === 'start' ? placeInfo(it).join(' · ') : '';
        return `<tr><td class="t">${esc(e.time ?? '')}</td><td>${esc(e.role === 'end' ? `Ende: ${it.title}` : it.title)}${it.location && e.role === 'start' ? `<div class="m">${esc(it.location)}</div>` : ''}${where ? `<div class="m">${esc(where)}</div>` : ''}</td></tr>`;
      });
      const head = cd ? `${DAY_KIND[cd.kind] ?? ''}${cd.portName ? ` · ${esc(cd.portName)}` : ''}${cd.allAboard ? ` · Alle an Bord ${esc(cd.allAboard)}${cd.shipOffset ? ` (${esc(shipTime(cd.allAboard, cd.shipOffset))} Bordzeit)` : ''}` : ''}` : '';
      return `<section class="day"><h3>${esc(fmtDate(d.date))}${head ? ` <span class="m">${head}</span>` : ''}</h3>${rows.length ? `<table>${rows.join('')}</table>` : ''}</section>`;
    })
    .join('');

  const route = cruises
    .map((c) => `<h3>${esc(c.shipName)}${c.cabin ? ` · Kabine ${esc(c.cabin)}` : ''}</h3><table class="route"><tr><th>Datum</th><th>Hafen</th><th>An</th><th>Ab</th><th>Alle an Bord</th></tr>${c.days
      .map((d) => `<tr><td>${esc(d.date.split('-').reverse().join('.'))}</td><td>${esc(d.kind === 'sea' ? 'Seetag' : d.portName ?? '')}${d.tender ? ' (Tender)' : ''}${d.shipOffset ? `<div class="m">${esc(shipOffsetText(d.shipOffset))}</div>` : ''}</td><td>${esc(d.arrival ?? '')}</td><td>${esc(d.departure ?? '')}</td><td>${esc(d.allAboard ?? '')}</td></tr>`)
      .join('')}</table>`)
    .join('');

  const money = costs.currencies.map((c) => `<tr><td>${esc(c.currency)}</td><td class="n">${c.total.toFixed(2)}</td><td class="n">${c.paid.toFixed(2)}</td><td class="n">${c.open.toFixed(2)}</td></tr>`).join('');

  return `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(trip.title)} – Reisebuch</title>
<style>
body{font-family:-apple-system,system-ui,"Segoe UI",sans-serif;color:#1a2735;margin:24px;line-height:1.4;font-size:14px}
h1{font-size:26px;margin:0 0 4px;color:#14385c}h2{font-size:17px;margin:28px 0 8px;color:#14385c;border-bottom:1px solid #d8dee5;padding-bottom:4px}
h3{font-size:14px;margin:14px 0 4px}.m{color:#5b6b7a;font-weight:400;font-size:12px}table{border-collapse:collapse;width:100%}td,th{padding:3px 6px;vertical-align:top;text-align:left}
td.t{width:52px;color:#5b6b7a;white-space:nowrap}.n{text-align:right;font-variant-numeric:tabular-nums}.route th{font-size:12px;color:#5b6b7a;border-bottom:1px solid #d8dee5}
.facts{display:flex;flex-wrap:wrap;gap:16px;margin:10px 0}.facts div{background:#f2f5f8;border-radius:8px;padding:6px 10px}.day{break-inside:avoid}
.notes{white-space:pre-wrap}footer{margin-top:30px;color:#8896a3;font-size:11px}@media print{body{margin:0}h2{break-after:avoid}}
</style></head><body>
<h1>${esc(trip.title)}</h1>
<div class="m">${esc(kind)}${span.start ? ` · ${esc(fmtDate(span.start))}${span.end && span.end !== span.start ? ` bis ${esc(fmtDate(span.end))}` : ''}` : ''}</div>
<div class="facts">${nights !== null ? `<div>${nights} Nächte</div>` : ''}${ports.size ? `<div>${ports.size} Häfen</div>` : ''}<div>${items.length} Einträge</div><div>${members.map((m) => esc(m.displayName)).join(', ')}</div></div>
${trip.notes ? `<h2>Notizen</h2><div class="notes">${esc(trip.notes)}</div>` : ''}
${route ? `<h2>Route</h2>${route}` : ''}
<h2>Ablauf</h2>${days || '<p class="m">Keine Einträge.</p>'}
${money ? `<h2>Kosten</h2><table><tr><th>Währung</th><th class="n">Gesamt</th><th class="n">Bezahlt</th><th class="n">Offen</th></tr>${money}</table><p class="m">Je Währung, nicht umgerechnet.</p>` : ''}
<footer>Reisebuch · erstellt ${esc(new Date().toLocaleDateString('de-CH'))}</footer>
</body></html>`;
}

/** Points that need attention, for the notification 7 days and 1 day before. */
export const readinessWorth = (points: ReadinessPoint[]) => points.filter((p) => p.level !== 'info');
export { toInstant };
