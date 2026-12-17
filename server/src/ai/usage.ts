/**
 * AI usage and estimated cost. Every provider reports tokens (and web searches) per request; they are summed per
 * month, provider and model. The cost is an estimate from a price table: Claude prices are built in (list prices,
 * November 2026), ChatGPT and Gemini prices are entered by the admin (they change and could not be verified here).
 */
import type { DB } from '../db.ts';
import type { ProviderId } from './providers.ts';

export interface Usage {
  input: number;
  output: number;
  searches: number;
}

type Sink = (provider: ProviderId, model: string, u: Usage) => void;
let sink: Sink | null = null;

/** buildApp sets the sink (database of the running app). Without it, usage is not recorded (tests of single parts). */
export function setUsageSink(fn: Sink | null): void {
  sink = fn;
}

/** Called by the providers after every request. Never throws. */
export function recordUsage(provider: ProviderId, model: string, u: Partial<Usage>): void {
  try {
    sink?.(provider, model, { input: Math.max(0, Math.round(u.input ?? 0)), output: Math.max(0, Math.round(u.output ?? 0)), searches: Math.max(0, Math.round(u.searches ?? 0)) });
  } catch {
    /* recording must never break the AI call */
  }
}

/** Anthropic usage object → Usage (cache writes and reads count as input). */
export function anthropicUsage(usage: any): Usage {
  return {
    input: (usage?.input_tokens ?? 0) + (usage?.cache_creation_input_tokens ?? 0) + (usage?.cache_read_input_tokens ?? 0),
    output: usage?.output_tokens ?? 0,
    searches: usage?.server_tool_use?.web_search_requests ?? 0,
  };
}

export function writeUsage(db: DB, provider: ProviderId, model: string, u: Usage, now = Date.now()): void {
  const month = new Date(now).toISOString().slice(0, 7);
  db.prepare(
    `INSERT INTO ai_usage (month, provider, model, input, output, searches, calls) VALUES (?, ?, ?, ?, ?, ?, 1)
     ON CONFLICT(month, provider, model) DO UPDATE SET input = input + excluded.input, output = output + excluded.output,
       searches = searches + excluded.searches, calls = calls + 1`,
  ).run(month, provider, model, u.input, u.output, u.searches);
}

// ---------- prices ----------

/** US dollars per million tokens and per 1000 web searches. */
export interface Price {
  input: number;
  output: number;
  search: number;
}

/** Claude list prices (per million tokens). Web search: 10 $ per 1000 searches. Longest prefix wins. */
const CLAUDE_PRICES: [string, Price][] = [
  ['claude-fable-5-2', { input: 8, output: 40, search: 10 }],
  ['claude-fable', { input: 10, output: 50, search: 10 }],
  ['claude-opus-5-5', { input: 4, output: 20, search: 10 }],
  ['claude-opus', { input: 5, output: 25, search: 10 }],
  ['claude-sonnet-4-6', { input: 3, output: 15, search: 10 }],
  ['claude-sonnet', { input: 2, output: 10, search: 10 }],
  ['claude-haiku-5-5', { input: 0.1, output: 0.5, search: 10 }],
  ['claude-haiku', { input: 1, output: 5, search: 10 }],
];

export type PriceSettings = Partial<Record<ProviderId, Partial<Price> | null>>;

export function readPriceSettings(db: DB): { prices: PriceSettings; monthlyBudget: number | null } {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'ai_prices'").get() as { value: string } | undefined;
  try {
    const v = row ? JSON.parse(row.value) : {};
    return { prices: v.prices ?? {}, monthlyBudget: typeof v.monthlyBudget === 'number' ? v.monthlyBudget : null };
  } catch {
    return { prices: {}, monthlyBudget: null };
  }
}

export function writePriceSettings(db: DB, v: { prices: PriceSettings; monthlyBudget: number | null }): void {
  db.prepare("INSERT INTO meta (key, value) VALUES ('ai_prices', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(v));
}

/** Price of a model: the admin's entry for the provider wins; Claude has built-in defaults; otherwise unknown (null). */
export function priceFor(provider: ProviderId, model: string, settings: PriceSettings): Price | null {
  const own = settings[provider];
  // A local model (Ollama) costs nothing per request.
  if (provider === 'ollama') return { input: 0, output: 0, search: 0 };
  const builtIn = provider === 'anthropic' ? CLAUDE_PRICES.find(([prefix]) => model.startsWith(prefix))?.[1] ?? null : null;
  if (own && typeof own.input === 'number' && typeof own.output === 'number') return { input: own.input, output: own.output, search: own.search ?? builtIn?.search ?? 0 };
  return builtIn;
}

export function costOf(u: Usage, p: Price): number {
  return (u.input / 1e6) * p.input + (u.output / 1e6) * p.output + (u.searches / 1000) * p.search;
}

export interface UsageRow extends Usage {
  provider: ProviderId;
  model: string;
  calls: number;
  /** Estimated cost in US dollars; null when no price is known for this provider. */
  cost: number | null;
}

export function monthUsage(db: DB, month: string): { month: string; rows: UsageRow[]; total: number; complete: boolean } {
  const { prices } = readPriceSettings(db);
  const rows = (db.prepare('SELECT * FROM ai_usage WHERE month = ? ORDER BY provider, model').all(month) as any[]).map((r) => {
    const u = { input: Number(r.input), output: Number(r.output), searches: Number(r.searches) };
    const p = priceFor(r.provider, r.model, prices);
    return { provider: r.provider as ProviderId, model: String(r.model), calls: Number(r.calls), ...u, cost: p ? Math.round(costOf(u, p) * 100) / 100 : null };
  });
  return { month, rows, total: Math.round(rows.reduce((s, r) => s + (r.cost ?? 0), 0) * 100) / 100, complete: rows.every((r) => r.cost !== null) };
}

export const monthKey = (now = Date.now(), back = 0): string => {
  const d = new Date(now);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - back);
  return d.toISOString().slice(0, 7);
};
