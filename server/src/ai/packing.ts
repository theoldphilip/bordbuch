/**
 * AI suggestion for the packing list: from the kind of trip, the places, the dates and the weather forecast. The model
 * only suggests; the user picks what goes onto the list. Nothing personal is sent (no names, no booking numbers).
 */
import { z } from 'zod';

export const PACKING_CATEGORIES = ['Dokumente', 'Kleidung', 'Hygiene', 'Gesundheit', 'Technik', 'Handgepäck', 'Sonstiges'] as const;
export type PackingCategory = (typeof PACKING_CATEGORIES)[number];

export const packingSchema = z.object({
  items: z.array(z.object({ text: z.string(), category: z.enum(PACKING_CATEGORIES) })),
});
export type PackingModelOutput = z.infer<typeof packingSchema>;

export interface PackingInput {
  kind: 'cruise' | 'city' | 'roundtrip';
  startDate: string | null;
  endDate: string | null;
  /** Places of the trip, e.g. "Rom", "Neapel (Hafentag)" */
  places: string[];
  /** Forecast lines, e.g. "12.05. Rom: 24°/15°, 10 % Regen" (only for the next 16 days) */
  weather: string[];
  /** What is already on the list (not suggested again) */
  existing: string[];
}

export const PACKING_PROMPT = `Du schlägst einer Familie Dinge für die Packliste einer Reise vor (Kreuzfahrt, Städtetrip/Urlaub oder Rundreise).
- Konkret und praktisch, kurz (z. B. "Reisepass", "Adapter Typ L für Italien", "Abendgarderobe für den Galaabend", "Regenjacke").
- Berücksichtige Reiseart, Orte, Dauer, Jahreszeit und das Wetter, wenn angegeben. Bei Kreuzfahrten an typische Bordregeln denken (z. B. keine Steckdosenleisten mit Überspannungsschutz, Bordkarte, Kleidung für Landgänge).
- Nichts vorschlagen, was schon auf der Liste steht (auch nicht in anderen Worten).
- Höchstens 30 Vorschläge, die wichtigsten zuerst. Kategorie aus der vorgegebenen Liste.
- Auf Deutsch. Keine Erklärungen, keine Mengenangaben außer wo sie wirklich helfen.`;

const KIND = { cruise: 'Kreuzfahrt', city: 'Städtetrip / Urlaub', roundtrip: 'Rundreise' } as const;

export function packingPrompt(input: PackingInput): string {
  return [
    `Reiseart: ${KIND[input.kind]}`,
    `Zeitraum: ${input.startDate ?? '?'} bis ${input.endDate ?? '?'}`,
    `Orte: ${input.places.length ? input.places.join(', ') : '(keine angegeben)'}`,
    input.weather.length ? `Wettervorhersage:\n${input.weather.join('\n')}` : 'Wettervorhersage: (noch keine)',
    `Schon auf der Liste:\n${input.existing.length ? input.existing.map((e) => `- ${e}`).join('\n') : '(leer)'}`,
    'Schlage Dinge für die Packliste vor.',
  ].join('\n\n');
}

/** Removes duplicates and what is already on the list; keeps it short. */
export function cleanPacking(out: PackingModelOutput, existing: string[]): PackingModelOutput['items'] {
  const seen = new Set(existing.map((e) => e.trim().toLowerCase()));
  const items: PackingModelOutput['items'] = [];
  for (const i of out.items) {
    const text = i.text.trim().slice(0, 120);
    const key = text.toLowerCase();
    if (!text || seen.has(key)) continue;
    seen.add(key);
    items.push({ text, category: i.category });
    if (items.length >= 30) break;
  }
  return items;
}
