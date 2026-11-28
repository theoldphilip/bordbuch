/**
 * Weather forecast per day of a trip (Open-Meteo, free, no key). The place of a day comes from the trip itself: port of
 * a cruise day, a stop of a round trip, the hotel, or the destination of a flight; days without a new place keep the
 * last one. Only place names go to Open-Meteo. Forecasts reach 16 days ahead and are cached for 3 hours.
 */
import type { DB } from './db.ts';
import { loadCruises, loadItems, loadTrip } from './model.ts';

export type FetchFn = typeof fetch;
const HOUR = 3_600_000;

export interface DayWeather {
  date: string;
  place: string;
  icon: string;
  text: string;
  tMax: number | null;
  tMin: number | null;
  /** max. chance of rain, percent */
  rain: number | null;
  /** max. wind, km/h */
  wind: number | null;
}

/** WMO weather codes → symbol and German text. */
export function describeCode(code: number): { icon: string; text: string } {
  if (code === 0) return { icon: '☀️', text: 'sonnig' };
  if (code <= 2) return { icon: '🌤️', text: 'leicht bewölkt' };
  if (code === 3) return { icon: '☁️', text: 'bedeckt' };
  if (code === 45 || code === 48) return { icon: '🌫️', text: 'Nebel' };
  if (code >= 51 && code <= 57) return { icon: '🌦️', text: 'Nieselregen' };
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return { icon: '🌧️', text: code >= 65 && code !== 80 ? 'starker Regen' : 'Regen' };
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return { icon: '🌨️', text: 'Schnee' };
  if (code >= 95) return { icon: '⛈️', text: 'Gewitter' };
  return { icon: '🌡️', text: '' };
}

const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Candidate place names of an address, most specific city-like part first: "Via Nazionale 22, 00184 Rom, Italien" → Rom, Italien, Via Nazionale. */
export function addressCandidates(location: string): string[] {
  const parts = location
    .split(',')
    .map((p) => p.replace(/\b\d{3,6}\b/g, '').replace(/\d+[a-z]?\b/gi, '').trim())
    .filter((p) => p.length > 1 && !/\b(via|str\.?|straße|strasse|street|st\.|rue|calle|avenida|avenue|platz|piazza|road|weg|gasse)\b/i.test(p));
  return [...parts.slice(0, -1).reverse(), ...parts.slice(-1)];
}

/** Place names per date of the trip (only dates with a time span of the trip). */
export function placesByDate(db: DB, tripId: string): { date: string; candidates: string[]; label: string }[] {
  const trip = loadTrip(db, tripId);
  const cruises = loadCruises(db, tripId);
  const items = loadItems(db, tripId);
  const byDate = new Map<string, { candidates: string[]; label: string; rank: number }>();
  const put = (date: string, candidates: string[], label: string, rank: number) => {
    const cur = byDate.get(date);
    if (candidates.length && (!cur || rank < cur.rank)) byDate.set(date, { candidates, label, rank });
  };
  for (const c of cruises) {
    for (const d of c.days) if (d.kind !== 'sea' && d.portName) put(d.date, [d.portName], d.portName, 0);
  }
  for (const i of items) {
    const start = i.startLocal.slice(0, 10);
    const end = (i.endLocal ?? i.startLocal).slice(0, 10);
    if (i.type === 'stop') for (let d = start; d <= end; d = addDays(d, 1)) put(d, [i.title], i.title, 1);
    if (i.type === 'hotel' && i.location) for (let d = start; d < end || d === start; d = addDays(d, 1)) put(d, addressCandidates(i.location), addressCandidates(i.location)[0] ?? i.title, 2);
    if (i.type === 'flight' || i.type === 'train') {
      const dest = i.title.split(/→|->/)[1]?.trim();
      if (dest) put(end, [dest], dest, 3);
    }
  }
  const dates = [...byDate.keys()].sort();
  const first = trip.startDate ?? dates[0];
  const last = trip.endDate ?? dates.at(-1);
  if (!first || !last) return [];
  const out: { date: string; candidates: string[]; label: string }[] = [];
  let current: { candidates: string[]; label: string } | null = null;
  for (let d = first; d <= last; d = addDays(d, 1)) {
    const here = byDate.get(d);
    if (here) current = here;
    if (current) out.push({ date: d, candidates: current.candidates, label: current.label });
    if (out.length > 60) break;
  }
  return out;
}

const cacheGet = (db: DB, key: string): any => {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined;
  try {
    return row ? JSON.parse(row.value) : null;
  } catch {
    return null;
  }
};
const cacheSet = (db: DB, key: string, v: unknown) =>
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(v));

/** Coordinates of a place name via Open-Meteo geocoding; towns and airports only (no countries). Cached, misses for 7 days. */
export async function geocode(db: DB, name: string, fetchFn: FetchFn, now = Date.now()): Promise<{ lat: number; lon: number } | null> {
  const key = `geo:${name.trim().toLowerCase()}`;
  const hit = cacheGet(db, key);
  if (hit && (hit.lat !== undefined || now - hit.at < 7 * 24 * HOUR)) return hit.lat !== undefined ? { lat: hit.lat, lon: hit.lon } : null;
  try {
    const res = await fetchFn(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name.trim())}&count=5&language=de&format=json`, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    const body = (await res.json()) as any;
    const r = (body?.results ?? []).find((x: any) => /^(PPL|AIRP)/.test(String(x?.feature_code ?? '')));
    if (!r) {
      cacheSet(db, key, { at: now });
      return null;
    }
    cacheSet(db, key, { lat: r.latitude, lon: r.longitude, at: now });
    return { lat: r.latitude, lon: r.longitude };
  } catch {
    return null;
  }
}

async function forecast(db: DB, lat: number, lon: number, fetchFn: FetchFn, now: number): Promise<Record<string, any> | null> {
  const key = `wx:${lat.toFixed(2)},${lon.toFixed(2)}`;
  const hit = cacheGet(db, key);
  if (hit && now - hit.at < 3 * HOUR) return hit.days;
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_speed_10m_max&timezone=auto&forecast_days=16`;
    const res = await fetchFn(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return hit?.days ?? null;
    const d = ((await res.json()) as any)?.daily ?? {};
    const days: Record<string, any> = {};
    (d.time ?? []).forEach((date: string, n: number) => {
      days[date] = { code: d.weather_code?.[n], tMax: d.temperature_2m_max?.[n], tMin: d.temperature_2m_min?.[n], rain: d.precipitation_probability_max?.[n], wind: d.wind_speed_10m_max?.[n] };
    });
    cacheSet(db, key, { at: now, days });
    return days;
  } catch {
    return hit?.days ?? null;
  }
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null);

/** Weather for the days of a trip that lie within the forecast (today to 15 days ahead). */
export async function tripWeather(db: DB, tripId: string, fetchFn: FetchFn = fetch, now = Date.now()): Promise<DayWeather[]> {
  const today = new Date(now).toISOString().slice(0, 10);
  const lastDay = addDays(today, 15);
  const days = placesByDate(db, tripId).filter((d) => d.date >= today && d.date <= lastDay);
  const out: DayWeather[] = [];
  const coords = new Map<string, { lat: number; lon: number } | null>();
  for (const d of days) {
    const key = d.candidates.join('|');
    if (!coords.has(key)) {
      let c: { lat: number; lon: number } | null = null;
      for (const name of d.candidates.slice(0, 3)) if ((c = await geocode(db, name, fetchFn, now))) break;
      coords.set(key, c);
    }
    const c = coords.get(key);
    if (!c) continue;
    const f = (await forecast(db, c.lat, c.lon, fetchFn, now))?.[d.date];
    if (!f || typeof f.code !== 'number') continue;
    out.push({ date: d.date, place: d.label, ...describeCode(f.code), tMax: num(f.tMax), tMin: num(f.tMin), rain: num(f.rain), wind: num(f.wind) });
  }
  return out;
}
