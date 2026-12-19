/**
 * Approximate conversion of trip costs into one currency (1.6.0). Rates are the daily reference rates of the European
 * Central Bank (one public XML file, no key), cached in the meta table and fetched at most every 12 hours. The result is
 * always marked as approximate: the bank or card rate of the real payment differs. Stored amounts are never changed.
 */
import type { DB } from './db.ts';
import type { TripCosts } from './costs.ts';

export const ECB_URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
const META_KEY = 'fx_rates';
const MAX_AGE_MS = 12 * 3_600_000;

export interface FxRates {
  /** Date of the ECB rates (JJJJ-MM-TT). */
  date: string;
  fetchedAt: string;
  /** Units of a currency for 1 EUR; EUR itself is 1. */
  rates: Record<string, number>;
}

export interface ConvertedCosts {
  currency: string;
  total: number;
  paid: number;
  open: number;
  /** Date of the rates used. */
  rateDate: string;
  /** Currencies the ECB has no rate for: left out of the sum. */
  missing: string[];
}

/** Reads the ECB XML: <Cube time='2026-12-18'> and <Cube currency='USD' rate='1.0412'/>. */
export function parseEcb(xml: string): { date: string; rates: Record<string, number> } | null {
  const date = /time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(xml)?.[1];
  const rates: Record<string, number> = { EUR: 1 };
  for (const m of xml.matchAll(/currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]/g)) {
    const r = Number(m[2]);
    if (r > 0) rates[m[1]!] = r;
  }
  return date && Object.keys(rates).length > 1 ? { date, rates } : null;
}

export function readFx(db: DB): FxRates | null {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(META_KEY) as { value: string } | undefined;
  try {
    return row ? (JSON.parse(row.value) as FxRates) : null;
  } catch {
    return null;
  }
}

/** Cached rates, refreshed when older than 12 h. A failed fetch keeps the old rates; with none at all it returns null. */
export async function currentFx(db: DB, fetchFn: typeof fetch, now = Date.now()): Promise<FxRates | null> {
  const cached = readFx(db);
  if (cached && now - Date.parse(cached.fetchedAt) < MAX_AGE_MS) return cached;
  try {
    const res = await fetchFn(ECB_URL, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const parsed = parseEcb(await res.text());
    if (!parsed) throw new Error('unerwartete Antwort');
    const fx: FxRates = { ...parsed, fetchedAt: new Date(now).toISOString() };
    db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(META_KEY, JSON.stringify(fx));
    return fx;
  } catch {
    return cached;
  }
}

const round = (n: number) => Math.round(n * 100) / 100;

/** amount in `from` → `to` over EUR; null if a rate is missing. */
export function convert(amount: number, from: string, to: string, rates: Record<string, number>): number | null {
  if (from === to) return amount;
  const a = rates[from];
  const b = rates[to];
  if (!a || !b) return null;
  return (amount / a) * b;
}

/**
 * Sum of all currencies in `home`. Only worth showing when at least one other currency is in the trip; otherwise null.
 * Amounts without currency are never part of it (as in the overview).
 */
export function convertCosts(costs: TripCosts, home: string, fx: FxRates): ConvertedCosts | null {
  if (!costs.currencies.some((c) => c.currency !== home)) return null;
  if (!fx.rates[home]) return null;
  let total = 0;
  let paid = 0;
  let open = 0;
  const missing: string[] = [];
  for (const c of costs.currencies) {
    const t = convert(c.total, c.currency, home, fx.rates);
    if (t === null) {
      missing.push(c.currency);
      continue;
    }
    total += t;
    paid += convert(c.paid, c.currency, home, fx.rates)!;
    open += convert(c.open, c.currency, home, fx.rates)!;
  }
  return { currency: home, total: round(total), paid: round(paid), open: round(open), rateDate: fx.date, missing };
}
