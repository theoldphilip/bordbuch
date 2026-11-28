/**
 * Packing list of a trip: shared by all members. Everybody on the trip may tick items off (also viewers: it is their
 * suitcase); adding, changing and deleting needs edit rights. Templates per kind of trip and an optional AI suggestion.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../app.ts';
import { describeAiError } from '../ai/anthropic.ts';
import { cleanPacking, PACKING_CATEGORIES, type PackingCategory } from '../ai/packing.ts';
import { requireTripRole, requireUser } from '../auth.ts';
import { tx } from '../db.ts';
import { loadCruises, loadTrip, touchTrip } from '../model.ts';
import { HttpError, newId, nowIso } from '../util.ts';
import { placesByDate, tripWeather } from '../weather.ts';

type Row = Record<string, any>;

export interface PackingItem {
  id: string;
  text: string;
  category: PackingCategory;
  assignee: string | null;
  checked: boolean;
  checkedBy: string | null;
  checkedAt: string | null;
  sort: number;
}

const fromRow = (r: Row): PackingItem => ({
  id: r.id,
  text: r.text,
  category: (PACKING_CATEGORIES as readonly string[]).includes(r.category) ? r.category : 'Sonstiges',
  assignee: r.assignee ?? null,
  checked: !!r.checked,
  checkedBy: r.checked_by ?? null,
  checkedAt: r.checked_at ?? null,
  sort: Number(r.sort),
});

const category = z.enum(PACKING_CATEGORIES);
const itemInput = z.object({ text: z.string().trim().min(1).max(120), category: category.default('Sonstiges'), assignee: z.string().nullish() });
const patchInput = z.object({ text: z.string().trim().min(1).max(120).optional(), category: category.optional(), assignee: z.string().nullish(), checked: z.boolean().optional() });

/** Templates: what most trips of a kind need. Short, no brand names. */
export const TEMPLATES: Record<string, { label: string; items: [PackingCategory, string][] }> = {
  basis: {
    label: 'Grundausstattung',
    items: [
      ['Dokumente', 'Reisepass / Ausweis'], ['Dokumente', 'Krankenversicherungskarte'], ['Dokumente', 'Kreditkarte und etwas Bargeld'],
      ['Dokumente', 'Buchungsunterlagen (in der App)'], ['Technik', 'Handy-Ladekabel'], ['Technik', 'Powerbank'], ['Technik', 'Reiseadapter'],
      ['Gesundheit', 'Persönliche Medikamente'], ['Gesundheit', 'Reiseapotheke'], ['Hygiene', 'Zahnbürste und Zahnpasta'], ['Hygiene', 'Duschzeug'],
      ['Hygiene', 'Sonnencreme'], ['Kleidung', 'Unterwäsche und Socken'], ['Kleidung', 'Bequeme Schuhe'], ['Kleidung', 'Schlafsachen'],
    ],
  },
  cruise: {
    label: 'Kreuzfahrt',
    items: [
      ['Dokumente', 'Bordkarte / Check-in-Unterlagen der Reederei'], ['Kleidung', 'Abendgarderobe für den Galaabend'], ['Kleidung', 'Badesachen'],
      ['Kleidung', 'Leichte Jacke für Deck und Abend'], ['Sonstiges', 'Tagesrucksack für Landgänge'], ['Gesundheit', 'Mittel gegen Seekrankheit'],
      ['Technik', 'Mehrfachstecker ohne Überspannungsschutz (an Bord erlaubt)'], ['Sonstiges', 'Magnethaken für die Kabine'], ['Sonstiges', 'Wäscheklammern'],
      ['Handgepäck', 'Badesachen und Medikamente fürs Handgepäck (Koffer kommen später)'],
    ],
  },
  city: {
    label: 'Städtetrip',
    items: [
      ['Sonstiges', 'Tagesrucksack'], ['Kleidung', 'Regenjacke oder Schirm'], ['Technik', 'Kopfhörer'], ['Sonstiges', 'Trinkflasche'],
      ['Dokumente', 'Tickets für Museen und Führungen (in der App)'],
    ],
  },
  roundtrip: {
    label: 'Rundreise',
    items: [
      ['Sonstiges', 'Wäschebeutel für getragene Kleidung'], ['Hygiene', 'Reisewaschmittel'], ['Technik', 'Autoladegerät'],
      ['Dokumente', 'Führerschein (Mietwagen)'], ['Sonstiges', 'Snacks für die Fahrt'],
    ],
  },
  flight: {
    label: 'Flug / Handgepäck',
    items: [
      ['Handgepäck', 'Flüssigkeiten-Beutel (max. 100 ml je Behälter)'], ['Handgepäck', 'Ladegeräte und Powerbank (nicht im Koffer)'],
      ['Handgepäck', 'Wechselkleidung'], ['Handgepäck', 'Nackenkissen'], ['Handgepäck', 'Medikamente'],
    ],
  },
  beach: {
    label: 'Strand und Sonne',
    items: [['Kleidung', 'Badesachen'], ['Kleidung', 'Sonnenhut'], ['Sonstiges', 'Sonnenbrille'], ['Sonstiges', 'Strandtuch'], ['Hygiene', 'After-Sun']],
  },
  cold: {
    label: 'Kälte',
    items: [['Kleidung', 'Warme Jacke'], ['Kleidung', 'Mütze, Schal, Handschuhe'], ['Kleidung', 'Thermounterwäsche'], ['Hygiene', 'Lippenpflege']],
  },
};

export function registerPackingRoutes(app: FastifyInstance, { db, ai, weatherFetch }: Ctx) {
  const list = (tripId: string) => (db.prepare('SELECT * FROM packing_items WHERE trip_id = ? ORDER BY category, sort, created_at').all(tripId) as Row[]).map(fromRow);
  const itemRow = (id: string): Row => {
    const r = db.prepare('SELECT * FROM packing_items WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw new HttpError(404, 'Eintrag der Packliste nicht gefunden');
    return r;
  };
  const checkAssignee = (tripId: string, assignee: string | null | undefined) => {
    if (assignee && !db.prepare('SELECT 1 FROM trip_members WHERE trip_id = ? AND user_id = ?').get(tripId, assignee)) throw new HttpError(400, 'Diese Person gehört nicht zur Reise');
  };
  const insert = (tripId: string, items: { text: string; category: PackingCategory; assignee?: string | null }[]): number => {
    const existing = new Set(list(tripId).map((i) => `${i.text.toLowerCase()}|${i.assignee ?? ''}`));
    let sort = Number((db.prepare('SELECT MAX(sort) AS m FROM packing_items WHERE trip_id = ?').get(tripId) as Row).m ?? 0);
    let added = 0;
    tx(db, () => {
      for (const i of items) {
        const key = `${i.text.toLowerCase()}|${i.assignee ?? ''}`;
        if (existing.has(key)) continue;
        existing.add(key);
        db.prepare('INSERT INTO packing_items (id, trip_id, text, category, assignee, sort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(newId(), tripId, i.text, i.category, i.assignee ?? null, ++sort, nowIso());
        added++;
      }
    });
    if (added) touchTrip(db, tripId);
    return added;
  };

  app.get<{ Params: { tripId: string } }>('/api/trips/:tripId/packing', async (req) => {
    const user = requireUser(req);
    requireTripRole(db, req.params.tripId, user.id, 'viewer');
    return {
      items: list(req.params.tripId),
      categories: PACKING_CATEGORIES,
      templates: Object.entries(TEMPLATES).map(([id, t]) => ({ id, label: t.label, count: t.items.length })),
      suggest: typeof ai.current()?.packing === 'function',
    };
  });

  app.post<{ Params: { tripId: string } }>('/api/trips/:tripId/packing', async (req, reply) => {
    const user = requireUser(req);
    requireTripRole(db, req.params.tripId, user.id, 'editor');
    const input = itemInput.parse(req.body);
    checkAssignee(req.params.tripId, input.assignee);
    if (!insert(req.params.tripId, [input])) throw new HttpError(409, 'Steht schon auf der Liste.');
    return reply.status(201).send({ items: list(req.params.tripId) });
  });

  /** Several items at once (chosen AI suggestions). Duplicates are skipped. */
  app.post<{ Params: { tripId: string } }>('/api/trips/:tripId/packing/bulk', async (req) => {
    const user = requireUser(req);
    requireTripRole(db, req.params.tripId, user.id, 'editor');
    const { items } = z.object({ items: z.array(itemInput).min(1).max(100) }).parse(req.body);
    for (const i of items) checkAssignee(req.params.tripId, i.assignee);
    const added = insert(req.params.tripId, items);
    return { added, items: list(req.params.tripId) };
  });

  app.post<{ Params: { tripId: string } }>('/api/trips/:tripId/packing/template', async (req) => {
    const user = requireUser(req);
    requireTripRole(db, req.params.tripId, user.id, 'editor');
    const { template } = z.object({ template: z.string() }).parse(req.body);
    const t = TEMPLATES[template];
    if (!t) throw new HttpError(400, 'Unbekannte Vorlage');
    const added = insert(req.params.tripId, t.items.map(([c, text]) => ({ text, category: c })));
    return { added, items: list(req.params.tripId) };
  });

  /** All ticks off again (e.g. for packing back home). */
  app.post<{ Params: { tripId: string } }>('/api/trips/:tripId/packing/reset', async (req) => {
    const user = requireUser(req);
    requireTripRole(db, req.params.tripId, user.id, 'editor');
    db.prepare('UPDATE packing_items SET checked = 0, checked_by = NULL, checked_at = NULL WHERE trip_id = ?').run(req.params.tripId);
    touchTrip(db, req.params.tripId);
    return { items: list(req.params.tripId) };
  });

  /** AI suggestions from kind, places, dates and weather. Nothing is saved; the client adds what the user picks via /bulk. */
  app.post<{ Params: { tripId: string } }>('/api/trips/:tripId/packing/suggest', async (req) => {
    const user = requireUser(req);
    const { tripId } = req.params;
    requireTripRole(db, tripId, user.id, 'editor');
    const extractor = ai.current();
    if (!extractor?.packing) throw new HttpError(409, 'Keine KI eingerichtet (Einstellungen → KI und Dokumente).');
    const trip = loadTrip(db, tripId);
    const places = [...new Set(placesByDate(db, tripId).map((p) => p.label))].slice(0, 15);
    for (const c of loadCruises(db, tripId)) places.push(`Kreuzfahrt mit ${c.shipName}`);
    const weather = (await tripWeather(db, tripId, weatherFetch).catch(() => [])).map((w) => `${w.date.slice(8, 10)}.${w.date.slice(5, 7)}. ${w.place}: ${w.text}, ${w.tMax ?? '?'}°/${w.tMin ?? '?'}°${w.rain !== null ? `, ${w.rain} % Regen` : ''}`);
    const existing = list(tripId).map((i) => i.text);
    try {
      const out = await extractor.packing({ kind: trip.kind, startDate: trip.startDate, endDate: trip.endDate, places, weather, existing });
      return { suggestions: cleanPacking(out, existing), model: extractor.model };
    } catch (err) {
      throw new HttpError(502, describeAiError(err));
    }
  });

  /** Tick off (every member) or change (editor). */
  app.patch<{ Params: { id: string } }>('/api/packing/:id', async (req) => {
    const user = requireUser(req);
    const row = itemRow(req.params.id);
    const input = patchInput.parse(req.body);
    const changesContent = input.text !== undefined || input.category !== undefined || input.assignee !== undefined;
    requireTripRole(db, row.trip_id, user.id, changesContent ? 'editor' : 'viewer');
    if (input.assignee !== undefined) checkAssignee(row.trip_id, input.assignee);
    db.prepare(
      `UPDATE packing_items SET text = ?, category = ?, assignee = ?, checked = ?, checked_by = ?, checked_at = ? WHERE id = ?`,
    ).run(
      input.text ?? row.text,
      input.category ?? row.category,
      input.assignee !== undefined ? input.assignee ?? null : row.assignee,
      input.checked === undefined ? row.checked : input.checked ? 1 : 0,
      input.checked === undefined ? row.checked_by : input.checked ? user.id : null,
      input.checked === undefined ? row.checked_at : input.checked ? nowIso() : null,
      row.id,
    );
    touchTrip(db, row.trip_id);
    return fromRow(itemRow(row.id));
  });

  app.delete<{ Params: { id: string } }>('/api/packing/:id', async (req, reply) => {
    const user = requireUser(req);
    const row = itemRow(req.params.id);
    requireTripRole(db, row.trip_id, user.id, 'editor');
    db.prepare('DELETE FROM packing_items WHERE id = ?').run(row.id);
    touchTrip(db, row.trip_id);
    return reply.status(204).send();
  });
}

/** Weather per day of a trip (Open-Meteo). */
export function registerWeatherRoutes(app: FastifyInstance, { db, weatherFetch }: Ctx) {
  app.get<{ Params: { tripId: string } }>('/api/trips/:tripId/weather', async (req) => {
    const user = requireUser(req);
    requireTripRole(db, req.params.tripId, user.id, 'viewer');
    return { days: await tripWeather(db, req.params.tripId, weatherFetch).catch(() => []), source: 'Open-Meteo' };
  });
}
