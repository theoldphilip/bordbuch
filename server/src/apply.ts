/**
 * Applying AI proposals of a document to its trip (moved out of routes/documents.ts in 1.5.0, behaviour unchanged), linking a
 * document to several entries, and "apply automatically when safe" with undo.
 *
 * Nothing from the AI is written without an apply: either the user's own (POST /attachments/:id/apply) or, since 1.5.0, an automatic
 * one that the user switched on (setting `autoApply`) and that only happens when `autoPlan` finds the analysis safe: only new entries,
 * all with high confidence, no problems, no warnings, no cruise. The user is told and can undo it (`undoAutoApply`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { DB } from './db.ts';
import { tx } from './db.ts';
import { buildProposals, findDay, mergeItem, type AnalysisView } from './ai/proposals.ts';
import type { ItemData, NormalizedExtraction } from './ai/types.ts';
import { attachmentsWithItems, itemFromRow, loadCruises, loadItems, touchTrip } from './model.ts';
import { cruiseCreateInput, cruiseDayInput, cruiseInput, infoList, itemInput, mergeInfos } from './schemas.ts';
import { HttpError, newId, nowIso } from './util.ts';
import { normalizePayment } from './costs.ts';
import { insertCruise, insertDay, updateCruise } from './routes/cruises.ts';
import { checkCruiseDay } from './routes/items.ts';

type Row = Record<string, any>;

export const applyInput = z.object({
  items: z
    .array(
      z.object({
        action: z.enum(['create', 'update', 'skip']),
        itemId: z.string().optional(),
        data: z.record(z.string(), z.unknown()),
      }),
    )
    .max(50)
    .default([]),
  cruise: z
    .object({
      action: z.enum(['create', 'update', 'skip']),
      cruiseId: z.string().optional(),
      data: z.record(z.string(), z.unknown()),
    })
    .nullish(),
});
export type ApplyInput = z.infer<typeof applyInput>;

// ---------------------------------------------------------------------------
// Links between documents and entries
// ---------------------------------------------------------------------------

/** All entries of each document: the main one (attachments.item_id) first, then the extra links. */
export function attachmentItemIds(db: DB, rows: Row[]): Map<string, string[]> {
  return new Map(attachmentsWithItems(db, rows).map((a) => [a.id, a.itemIds]));
}

/** Sets the entries of a document. The first one is the main entry (item_id); an empty list makes it a document of the whole trip. */
export function setAttachmentItems(db: DB, attachmentId: string, itemIds: string[]): void {
  const ids = [...new Set(itemIds)];
  db.prepare('UPDATE attachments SET item_id = ? WHERE id = ?').run(ids[0] ?? null, attachmentId);
  db.prepare('DELETE FROM attachment_items WHERE attachment_id = ?').run(attachmentId);
  const add = db.prepare('INSERT INTO attachment_items (attachment_id, item_id) VALUES (?, ?)');
  for (const id of ids.slice(1)) add.run(attachmentId, id);
}

/**
 * Before entries are deleted: documents that also belong to another entry stay and move to it; documents that only belong to the
 * deleted entries lose their files here (the rows go with the entries, ON DELETE CASCADE).
 */
export function releaseItemAttachments(db: DB, uploadDir: string, itemIds: string[]): void {
  const gone = new Set(itemIds);
  for (const itemId of itemIds) {
    for (const row of db.prepare('SELECT * FROM attachments WHERE item_id = ?').all(itemId) as Row[]) {
      const rest = (attachmentItemIds(db, [row]).get(row.id) ?? []).filter((id) => !gone.has(id));
      if (rest.length) {
        setAttachmentItems(db, row.id, rest);
      } else {
        fs.rm(path.join(uploadDir, row.stored_name), { force: true }, () => {});
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------

/** Files that were analysed together with this one (see POST .../documents/group). */
export const groupMembers = (db: DB, leadId: string, tripId: string, status = 'grouped'): Row[] =>
  db
    .prepare('SELECT * FROM attachments WHERE trip_id = ? AND analysis_status = ? AND analysis LIKE ? ORDER BY created_at, id')
    .all(tripId, status, `%"groupLead":"${leadId}"%`) as Row[];

/**
 * Excursions without a port day are linked to the one port day on their date. Documents arrive in any
 * order (an excursion voucher can be applied before the cruise itself), so this runs after every apply.
 */
export function linkExcursions(db: DB, tripId: string): void {
  const byDate = new Map<string, string[]>();
  for (const c of loadCruises(db, tripId)) {
    for (const d of c.days) if (d.kind === 'port') byDate.set(d.date, [...(byDate.get(d.date) ?? []), d.id]);
  }
  const open = db.prepare("SELECT id, start_local FROM items WHERE trip_id = ? AND type = 'excursion' AND cruise_day_id IS NULL").all(tripId) as Row[];
  for (const row of open) {
    const days = byDate.get(String(row.start_local).slice(0, 10));
    if (days?.length === 1) db.prepare('UPDATE items SET cruise_day_id = ? WHERE id = ?').run(days[0], row.id);
  }
}

export interface ApplyResult {
  createdItemIds: string[];
  updatedItemIds: string[];
  cruiseId: string | null;
}

/**
 * Writes the chosen proposals (validated like any edit, in one transaction) and files the document under every entry it produced or
 * updated (since 1.5.0, e.g. one booking for the outbound and the return flight). `auto` keeps the analysis for undo.
 */
export function applyAnalysis(db: DB, attachmentId: string, input: ApplyInput, opts: { auto?: { userId: string } } = {}): ApplyResult {
  const row = db.prepare('SELECT * FROM attachments WHERE id = ?').get(attachmentId) as Row | undefined;
  if (!row) throw new HttpError(404, 'Dokument nicht gefunden');
  const tripId: string = row.trip_id;
  const created: string[] = [];
  const updated: string[] = [];
  let cruiseId: string | null = null;

  tx(db, () => {
    // 1) Cruise first, so its days exist.
    const c = input.cruise;
    if (c && c.action === 'create') {
      const data = cruiseCreateInput.parse(c.data);
      cruiseId = newId();
      insertCruise(db, cruiseId, tripId, data);
      for (const d of data.days) insertDay(db, cruiseId, d);
      db.prepare("UPDATE trips SET kind = 'cruise' WHERE id = ?").run(tripId);
    } else if (c && c.action === 'update') {
      const existing = loadCruises(db, tripId).find((x) => x.id === c.cruiseId);
      if (!existing) throw new HttpError(400, 'Die zu aktualisierende Kreuzfahrt gehört nicht zu dieser Reise');
      cruiseId = existing.id;
      const patch = cruiseInput.parse({
        shipName: existing.shipName,
        cruiseLine: (c.data.cruiseLine as string | null) ?? existing.cruiseLine,
        cabin: (c.data.cabin as string | null) ?? existing.cabin,
        bookingRef: (c.data.bookingRef as string | null) ?? existing.bookingRef,
        notes: existing.notes ?? (c.data.notes as string | null) ?? null,
        infos: mergeInfos(existing.infos, infoList.parse(c.data.infos ?? [])),
        // Price and payment state from the document only fill gaps; what the user already entered stays.
        cost: existing.cost ?? (c.data.cost as number | null) ?? null,
        currency: existing.cost != null ? existing.currency : ((c.data.currency as string | null) ?? existing.currency),
        ...(existing.paymentStatus
          ? { paymentStatus: existing.paymentStatus, paidAmount: existing.paidAmount, dueDate: existing.dueDate }
          : {
              paymentStatus: (c.data.paymentStatus as string | null) ?? null,
              paidAmount: (c.data.paidAmount as number | null) ?? null,
              dueDate: (c.data.dueDate as string | null) ?? existing.dueDate,
            }),
      });
      updateCruise(db, existing.id, patch);
      const days = z.array(cruiseDayInput).max(200).parse(c.data.days ?? []);
      for (const d of days) {
        const same = findDay(existing, d);
        if (!same) {
          insertDay(db, existing.id, d);
          continue;
        }
        const m = {
          date: d.date, kind: d.kind,
          portName: d.portName ?? same.portName, country: d.country ?? same.country, timezone: d.timezone ?? same.timezone,
          arrival: d.arrival ?? same.arrival, departure: d.departure ?? same.departure, allAboard: d.allAboard ?? same.allAboard,
          tender: d.tender || same.tender, notes: same.notes ?? d.notes, infos: mergeInfos(same.infos, d.infos),
        };
        db.prepare(
          `UPDATE cruise_days SET date = ?, kind = ?, port_name = ?, country = ?, timezone = ?, arrival = ?, departure = ?,
                  all_aboard = ?, tender = ?, notes = ?, infos = ? WHERE id = ?`,
        ).run(m.date, m.kind, m.portName, m.country, m.timezone, m.arrival, m.departure, m.allAboard, m.tender ? 1 : 0, m.notes, JSON.stringify(m.infos), same.id);
      }
    }

    // 2) Items
    for (const entry of input.items) {
      if (entry.action === 'skip') continue;
      if (entry.action === 'create') {
        const data = normalizePayment(itemInput.parse(entry.data));
        checkCruiseDay(db, tripId, data.cruiseDayId);
        const id = newId();
        const now = nowIso();
        db.prepare(
          `INSERT INTO items (id, trip_id, type, title, start_local, start_tz, end_local, end_tz, location, confirmation, provider,
                              cost, currency, payment_status, paid_amount, due_date, notes, details, cruise_day_id, infos, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id, tripId, data.type, data.title, data.startLocal, data.startTz, data.endLocal, data.endTz, data.location,
          data.confirmation, data.provider, data.cost, data.currency, data.paymentStatus, data.paidAmount, data.dueDate,
          data.notes, JSON.stringify(data.details), data.cruiseDayId, JSON.stringify(data.infos), now, now,
        );
        created.push(id);
      } else {
        const existingRow = db.prepare('SELECT * FROM items WHERE id = ? AND trip_id = ?').get(entry.itemId ?? '', tripId) as Row | undefined;
        if (!existingRow) throw new HttpError(400, 'Der zu aktualisierende Eintrag gehört nicht zu dieser Reise');
        const existing = itemFromRow(existingRow);
        const base: ItemData = {
          type: existing.type, title: existing.title, startLocal: '', startTz: null, endLocal: null, endTz: null, location: null,
          confirmation: null, provider: null, cost: null, currency: null, notes: null, cruiseDayId: null, details: {}, infos: [],
        };
        const merged = normalizePayment(itemInput.parse(mergeItem(existing, { ...base, ...(entry.data as Partial<ItemData>) })));
        checkCruiseDay(db, tripId, merged.cruiseDayId);
        db.prepare(
          `UPDATE items SET title = ?, start_local = ?, start_tz = ?, end_local = ?, end_tz = ?, location = ?, confirmation = ?,
                  provider = ?, cost = ?, currency = ?, payment_status = ?, paid_amount = ?, due_date = ?, notes = ?, details = ?,
                  cruise_day_id = ?, infos = ?, updated_at = ? WHERE id = ?`,
        ).run(
          merged.title, merged.startLocal, merged.startTz, merged.endLocal, merged.endTz, merged.location, merged.confirmation,
          merged.provider, merged.cost, merged.currency, merged.paymentStatus, merged.paidAmount, merged.dueDate,
          merged.notes, JSON.stringify(merged.details), merged.cruiseDayId, JSON.stringify(merged.infos), nowIso(), existing.id,
        );
        updated.push(existing.id);
      }
    }

    if (created.length + updated.length === 0 && !cruiseId) throw new HttpError(400, 'Es wurde nichts zum Übernehmen ausgewählt');

    linkExcursions(db, tripId);

    // Several stations make it a round trip (a trip created with "automatic" starts as city trip).
    const stops = (db.prepare("SELECT count(*) AS n FROM items WHERE trip_id = ? AND type = 'stop'").get(tripId) as { n: number }).n;
    if (stops >= 2) db.prepare("UPDATE trips SET kind = 'roundtrip' WHERE id = ? AND kind = 'city'").run(tripId);

    // 3) File the document (and the files read with it) under every entry it produced or updated; without any, it keeps its entry.
    const linked = [...created, ...updated];
    const members = groupMembers(db, attachmentId, tripId);
    for (const m of members) {
      setAttachmentItems(db, m.id, linked.length ? linked : (attachmentItemIds(db, [m]).get(m.id) ?? []));
      // Automatic: members keep their group mark so that undo can bring the group back.
      if (opts.auto) db.prepare("UPDATE attachments SET analysis_status = 'applied' WHERE id = ?").run(m.id);
      else db.prepare("UPDATE attachments SET analysis_status = 'applied', analysis = NULL WHERE id = ?").run(m.id);
    }
    setAttachmentItems(db, attachmentId, linked.length ? linked : (attachmentItemIds(db, [row]).get(attachmentId) ?? []));
    if (opts.auto) {
      db.prepare("UPDATE attachments SET analysis_status = 'applied', analysis_error = NULL, auto_applied = ? WHERE id = ?").run(
        JSON.stringify({ at: nowIso(), userId: opts.auto.userId, itemIds: created, memberIds: members.map((m) => m.id) }),
        attachmentId,
      );
    } else {
      db.prepare("UPDATE attachments SET analysis_status = 'applied', analysis_error = NULL, auto_applied = NULL WHERE id = ?").run(attachmentId);
    }
    touchTrip(db, tripId);
  });

  return { createdItemIds: created, updatedItemIds: updated, cruiseId };
}

// ---------------------------------------------------------------------------
// Automatically, when safe
// ---------------------------------------------------------------------------

/**
 * What an automatic apply would do, or null if the analysis is not safe enough. Safe means: no cruise, no warnings, every entry with
 * high confidence and without problems, and only new entries. An entry that is already there without any difference is skipped;
 * any update of an existing entry needs a person to look at it. At least one new entry.
 */
export function autoPlan(view: AnalysisView): ApplyInput | null {
  if (view.cruise || view.warnings.length > 0 || view.items.length === 0) return null;
  const items: ApplyInput['items'] = [];
  for (const p of view.items) {
    if (p.confidence !== 'high' || p.problems.length > 0) return null;
    if (p.match) {
      if (p.match.changes.length > 0) return null;
      items.push({ action: 'skip', data: {} });
    } else {
      items.push({ action: 'create', data: p.data as unknown as Record<string, unknown> });
    }
  }
  return items.some((i) => i.action === 'create') ? { items } : null;
}

/** Notification after an automatic apply: what was added, and that it can be taken back in the app. */
export function autoMessage(source: string, titles: string[]): { title: string; body: string } {
  const list = titles.filter(Boolean).slice(0, 3).join(', ') + (titles.length > 3 ? ` und ${titles.length - 3} weitere` : '');
  return {
    title: `✅ Automatisch übernommen: ${titles.length} ${titles.length === 1 ? 'Eintrag' : 'Einträge'}`,
    body: `${source}: ${list}. Rückgängig unter Dokumente.`.slice(0, 240),
  };
}

/** Applies a done analysis automatically when it is safe. Returns the new entries, or null when it stays for review. Never throws. */
export function tryAutoApply(db: DB, attachmentId: string, userId: string): { titles: string[]; itemIds: string[] } | null {
  try {
    const row = db.prepare('SELECT * FROM attachments WHERE id = ?').get(attachmentId) as Row | undefined;
    if (!row || row.analysis_status !== 'done' || !row.analysis) return null;
    const analysis = JSON.parse(row.analysis) as NormalizedExtraction;
    const plan = autoPlan(buildProposals(analysis, { items: loadItems(db, row.trip_id), cruises: loadCruises(db, row.trip_id) }));
    if (!plan) return null;
    const result = applyAnalysis(db, attachmentId, plan, { auto: { userId } });
    const titles = plan.items.filter((i) => i.action === 'create').map((i) => String(i.data.title ?? ''));
    return { titles, itemIds: result.createdItemIds };
  } catch {
    return null;
  }
}

/**
 * Takes an automatic apply back: deletes the entries it created (the document and its files stay) and puts the proposals back for
 * review. Entries changed by hand since then are kept, so nothing typed in afterwards is lost.
 */
export function undoAutoApply(db: DB, attachmentId: string): { removed: number; kept: number } {
  const row = db.prepare('SELECT * FROM attachments WHERE id = ?').get(attachmentId) as Row | undefined;
  if (!row) throw new HttpError(404, 'Dokument nicht gefunden');
  if (!row.auto_applied || row.analysis_status !== 'applied' || !row.analysis) {
    throw new HttpError(409, 'Dieses Dokument wurde nicht automatisch übernommen oder ist schon zurückgenommen.');
  }
  const auto = JSON.parse(row.auto_applied) as { at: string; itemIds: string[]; memberIds?: string[] };
  let removed = 0;
  let kept = 0;
  tx(db, () => {
    const all = [row, ...(auto.memberIds ?? []).map((id) => db.prepare('SELECT * FROM attachments WHERE id = ?').get(id) as Row | undefined).filter((r): r is Row => !!r)];
    // Detach the documents from the entries first: deleting an entry would delete documents filed under it.
    for (const r of all) {
      const rest = (attachmentItemIds(db, [r]).get(r.id) ?? []).filter((id) => !auto.itemIds.includes(id));
      setAttachmentItems(db, r.id, rest);
    }
    for (const id of auto.itemIds) {
      const item = db.prepare('SELECT created_at, updated_at FROM items WHERE id = ?').get(id) as Row | undefined;
      if (!item) continue;
      const otherDocs = db.prepare('SELECT 1 FROM attachments WHERE item_id = ? UNION SELECT 1 FROM attachment_items WHERE item_id = ?').get(id, id);
      if (item.updated_at !== item.created_at || otherDocs) {
        kept++;
        continue;
      }
      db.prepare('DELETE FROM items WHERE id = ?').run(id);
      removed++;
    }
    for (const r of all.slice(1)) db.prepare("UPDATE attachments SET analysis_status = 'grouped' WHERE id = ?").run(r.id);
    db.prepare("UPDATE attachments SET analysis_status = 'done', auto_applied = NULL WHERE id = ?").run(attachmentId);
    touchTrip(db, row.trip_id);
  });
  return { removed, kept };
}
