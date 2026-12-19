import type { CostKind, CruiseDayKind, Item, ItemType, PaymentStatus, TripKind } from './types.ts';

const locale = 'de-CH';

const parseDate = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00`);

export function fmtDate(d: string | null, opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' }) {
  if (!d) return '';
  return parseDate(d).toLocaleDateString(locale, opts);
}

export const fmtDayHeader = (d: string) =>
  parseDate(d).toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'long' });

export function fmtRange(start: string | null, end: string | null) {
  if (!start) return 'Noch keine Daten';
  if (!end || end === start) return fmtDate(start);
  const s = parseDate(start);
  const e = parseDate(end);
  if (s.getFullYear() === e.getFullYear()) {
    return `${fmtDate(start, { day: 'numeric', month: 'short' })} – ${fmtDate(end)}`;
  }
  return `${fmtDate(start)} – ${fmtDate(end)}`;
}

export function daysUntil(date: string | null): number | null {
  if (!date) return null;
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  return Math.round((parseDate(date).getTime() - today.getTime()) / 86_400_000);
}

export function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function addDays(date: string, n: number) {
  const d = parseDate(date);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function fmtSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Without a known currency only the number is shown: guessing one (CHF) would be wrong for euro bookings. */
export function fmtMoney(amount: number, currency: string | null) {
  if (!currency) return `${amount.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (ohne Währung)`;
  try {
    return amount.toLocaleString(locale, { style: 'currency', currency });
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}

/** Short zone label, e.g. "MESZ" or "GMT-4", for a given zone on a given date. */
export function tzLabel(tz: string, date: string) {
  try {
    const parts = new Intl.DateTimeFormat(locale, { timeZone: tz, timeZoneName: 'short' }).formatToParts(parseDate(date));
    return parts.find((p) => p.type === 'timeZoneName')?.value ?? tz;
  } catch {
    return tz;
  }
}

export const ITEM_TYPES: { type: ItemType; label: string; icon: string }[] = [
  { type: 'flight', label: 'Flug', icon: '✈️' },
  { type: 'train', label: 'Zug', icon: '🚆' },
  { type: 'transfer', label: 'Transfer', icon: '🚐' },
  { type: 'stop', label: 'Station', icon: '📍' },
  { type: 'hotel', label: 'Übernachtung', icon: '🏨' },
  { type: 'parking', label: 'Parkplatz', icon: '🅿️' },
  { type: 'car_rental', label: 'Mietwagen', icon: '🚗' },
  { type: 'bus', label: 'Bus', icon: '🚌' },
  { type: 'ferry', label: 'Fähre', icon: '⛴️' },
  { type: 'excursion', label: 'Landausflug', icon: '🧭' },
  { type: 'activity', label: 'Aktivität', icon: '🎟️' },
  { type: 'restaurant', label: 'Restaurant', icon: '🍽️' },
  { type: 'expense', label: 'Ausgabe', icon: '🧾' },
  { type: 'note', label: 'Notiz', icon: '📝' },
];
export const TRIP_KINDS: { kind: TripKind; label: string; icon: string; hint: string }[] = [
  { kind: 'cruise', label: 'Kreuzfahrt', icon: '🛳️', hint: 'Mit Anreise, Hafentagen und Abreise' },
  { kind: 'city', label: 'Städtetrip / Urlaub', icon: '🏙️', hint: 'Flug, Hotel, Mietwagen und Aktivitäten an einem Ort' },
  { kind: 'roundtrip', label: 'Rundreise', icon: '🗺️', hint: 'Mehrere Stationen nacheinander' },
];
export const PAYMENT_STATUSES: { status: PaymentStatus; label: string }[] = [
  { status: 'open', label: 'offen' },
  { status: 'deposit', label: 'angezahlt' },
  { status: 'paid', label: 'bezahlt' },
];
export const paymentLabel = (s: PaymentStatus | null) => PAYMENT_STATUSES.find((x) => x.status === s)?.label ?? 'keine Angabe';

/** Label and icon of a cost line: an entry type or the cruise itself. */
export function costKindInfo(k: CostKind, count = 1): { label: string; icon: string } {
  if (k === 'cruise') return { label: count === 1 ? 'Kreuzfahrt' : 'Kreuzfahrten', icon: '🛳️' };
  const t = itemTypeInfo(k);
  return { label: t.label, icon: t.icon };
}

export const tripKindInfo = (k: TripKind | undefined) => TRIP_KINDS.find((x) => x.kind === k) ?? TRIP_KINDS[0]!;

export const itemTypeInfo = (t: ItemType) => ITEM_TYPES.find((x) => x.type === t)!;

export const startLabel: Partial<Record<ItemType, string>> = {
  flight: 'Abflug',
  train: 'Abfahrt',
  bus: 'Abfahrt',
  ferry: 'Abfahrt',
  transfer: 'Abholung',
  car_rental: 'Abholung',
  parking: 'Einfahrt',
  hotel: 'Check-in',
  stop: 'Ankunft',
};
export const endLabel: Partial<Record<ItemType, string>> = {
  flight: 'Ankunft',
  train: 'Ankunft',
  bus: 'Ankunft',
  ferry: 'Ankunft',
  transfer: 'Ankunft',
  car_rental: 'Rückgabe',
  parking: 'Ausfahrt',
  hotel: 'Check-out',
  stop: 'Abreise',
};

export const DAY_KINDS: { kind: CruiseDayKind; label: string; icon: string }[] = [
  { kind: 'embarkation', label: 'Einschiffung', icon: '🛳️' },
  { kind: 'port', label: 'Hafentag', icon: '⚓' },
  { kind: 'sea', label: 'Seetag', icon: '🌊' },
  { kind: 'disembarkation', label: 'Ausschiffung', icon: '🧳' },
];
export const dayKindInfo = (k: CruiseDayKind) => DAY_KINDS.find((x) => x.kind === k)!;

/** Where to be (terminal, desk, gate, belt, platform): shown prominently because it is what you look for on the day. */
const PLACE_LABELS: Partial<Record<ItemType, [string, string][]>> = {
  flight: [['terminal', 'Terminal'], ['checkinDesk', 'Schalter'], ['gate', 'Gate'], ['baggageBelt', 'Kofferband']],
  train: [['platform', 'Gleis']],
  car_rental: [['desk', 'Schalter']],
};
export function placeLine(item: Item): string {
  const d = (item.details ?? {}) as Record<string, string | undefined>;
  return (PLACE_LABELS[item.type] ?? [])
    .filter(([key]) => d[key]?.trim())
    .map(([key, label]) => `${label} ${d[key]!.trim()}`)
    .join(' · ');
}

/** One-line summary of type-specific details for list views. */
export function itemSubtitle(item: Item): string {
  const d = item.details ?? {};
  const parts: string[] = [];
  if (d.from || d.to) parts.push(`${d.from ?? '?'} → ${d.to ?? '?'}`);
  if (d.flightNumber) parts.push(d.flightNumber);
  if (d.trainNumber) parts.push(d.trainNumber);
  if (item.type === 'excursion') parts.push(d.bookedVia === 'private' ? 'privat gebucht' : 'über Reederei');
  if (d.mode) parts.push(d.mode);
  if (d.plate) parts.push(d.plate);
  if (d.meetingPoint) parts.push(`Treffpunkt: ${d.meetingPoint}`);
  if (item.location && !(d.from || d.to)) parts.push(item.location);
  if (item.provider) parts.push(item.provider);
  return parts.join(' · ');
}

export const ROLE_LABELS = { owner: 'Besitzer', editor: 'Bearbeiten', viewer: 'Nur ansehen' } as const;

export const COMMON_TIMEZONES = [
  'Europe/Zurich',
  'Europe/Berlin',
  'Europe/London',
  'Europe/Lisbon',
  'Europe/Madrid',
  'Europe/Rome',
  'Europe/Athens',
  'Europe/Istanbul',
  'Europe/Oslo',
  'Atlantic/Reykjavik',
  'Atlantic/Canary',
  'Asia/Dubai',
  'Asia/Singapore',
  'America/New_York',
  'America/Los_Angeles',
  'America/Puerto_Rico',
  'America/Anchorage',
  'Pacific/Honolulu',
  'Australia/Sydney',
];

// ---------- time zone arithmetic for the "now" marker (same method as the server's timeline) ----------
const dtfCache = new Map<string, Intl.DateTimeFormat>();
function zoneFormat(tz: string): Intl.DateTimeFormat {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    dtfCache.set(tz, f);
  }
  return f;
}
function zoneOffsetMs(utcMs: number, tz: string): number {
  const parts = zoneFormat(tz).formatToParts(new Date(utcMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - Math.floor(utcMs / 1000) * 1000;
}

/** Local "YYYY-MM-DD[THH:MM]" in an IANA zone to a UTC timestamp in ms. A bare date means the end of that day. */
export function localToInstant(local: string, tz: string): number {
  const full = local.length > 10 ? local : `${local}T23:59`;
  const [datePart, timePart] = full.split('T') as [string, string];
  const [y, m, d] = datePart.split('-').map(Number) as [number, number, number];
  const [h, mi] = timePart.split(':').map(Number) as [number, number];
  const guess = Date.UTC(y, m - 1, d, h, mi);
  const first = guess - zoneOffsetMs(guess, tz);
  return guess - zoneOffsetMs(first, tz);
}

/** Today's date (YYYY-MM-DD) in a zone. */
export function todayIn(tz: string, now: number): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
}

// ---------------------------------------------------------------------------
// Maps (1.5.0): places of an entry and links to Apple Maps / Google Maps. Same rules as MapLinks in the iPhone app.
// ---------------------------------------------------------------------------
export interface MapPlace {
  label: string;
  query: string;
}

/** Entries at a fixed place: a city alone in "Ort" is searched together with the title ("Hotel Rio, Lissabon"). */
const PLACE_TYPES = new Set(['hotel', 'restaurant', 'parking', 'excursion', 'car_rental', 'activity']);

export function mapPlaces(item: { type: string; title: string; location: string | null; details?: Record<string, string | undefined> }): MapPlace[] {
  const d = item.details ?? {};
  const out: MapPlace[] = [];
  const add = (label: string, query: string | undefined | null) => {
    const q = query?.trim();
    if (q && !out.some((p) => p.query.toLowerCase() === q.toLowerCase())) out.push({ label, query: q });
  };
  const loc = item.location?.trim();
  if (loc) {
    const cityOnly = !/\d/.test(loc) && PLACE_TYPES.has(item.type) && item.title.trim() && !loc.toLowerCase().includes(item.title.trim().toLowerCase());
    add(item.type === 'hotel' ? 'Adresse' : 'Ort', cityOnly ? `${item.title.trim()}, ${loc}` : loc);
  } else if (item.type === 'hotel' || item.type === 'restaurant') {
    add(item.type === 'hotel' ? 'Hotel' : 'Restaurant', item.title);
  }
  if (item.type === 'flight') add('Abflug', d.from ? `${d.from} Airport` : null);
  if (['train', 'bus', 'ferry', 'transfer'].includes(item.type)) {
    add('Von', d.from);
    add('Nach', d.to);
  }
  if (item.type === 'car_rental') add('Rückgabe', d.returnLocation);
  return out;
}

export const appleMapsUrl = (q: string) => `https://maps.apple.com/?q=${encodeURIComponent(q)}`;
export const googleMapsUrl = (q: string) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
