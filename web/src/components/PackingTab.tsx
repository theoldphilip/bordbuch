import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, errorMessage } from '../api.ts';
import type { TripDetail } from '../types.ts';
import { ErrorBox } from './ui.tsx';

interface PackingItem {
  id: string;
  text: string;
  category: string;
  assignee: string | null;
  checked: boolean;
  checkedBy: string | null;
  checkedAt: string | null;
}
interface PackingList {
  items: PackingItem[];
  categories: string[];
  templates: { id: string; label: string; count: number }[];
  suggest: boolean;
}

/** Packing list of a trip: shared by all members, everybody can tick off, editors add and change. */
export function PackingTab({ detail, canEdit }: { detail: TripDetail; canEdit: boolean }) {
  const tripId = detail.trip.id;
  const [data, setData] = useState<PackingList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [category, setCategory] = useState('Sonstiges');
  const [assignee, setAssignee] = useState('');
  const [filter, setFilter] = useState<'all' | 'open' | string>('all');
  const [suggestions, setSuggestions] = useState<{ text: string; category: string; pick: boolean }[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api.get<PackingList>(`/api/trips/${tripId}/packing`));
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [tripId]);
  useEffect(() => {
    void load();
  }, [load]);

  const run = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(what);
    setError(null);
    try {
      await fn();
      await load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  // Tick at once (the list should feel instant), then save; on error the reload shows the real state.
  const toggle = (item: PackingItem, checked: boolean) => {
    setData((d) => (d ? { ...d, items: d.items.map((x) => (x.id === item.id ? { ...x, checked } : x)) } : d));
    void run(`c-${item.id}`, () => api.patch(`/api/packing/${item.id}`, { checked }));
  };

  const name = (id: string | null) => detail.members.find((m) => m.userId === id)?.displayName ?? null;
  const visible = useMemo(
    () =>
      (data?.items ?? []).filter((i) => (filter === 'all' ? true : filter === 'open' ? !i.checked : i.assignee === filter || i.assignee === null)),
    [data, filter],
  );
  if (!data) return error ? <ErrorBox error={error} /> : <p className="muted">Lädt…</p>;

  const done = data.items.filter((i) => i.checked).length;
  const groups = data.categories.map((c) => ({ c, items: visible.filter((i) => i.category === c) })).filter((g) => g.items.length);

  return (
    <div className="stack packing">
      <section className="card">
        <div className="packing-head">
          <h3>Packliste</h3>
          <span className="muted">{data.items.length ? `${done} von ${data.items.length} gepackt` : 'noch leer'}</span>
        </div>
        {data.items.length > 0 && <progress className="packing-progress" max={data.items.length} value={done} />}
        <div className="row-buttons">
          {[['all', 'Alle'], ['open', 'Noch offen'], ...detail.members.map((m) => [m.userId, m.displayName])].map(([id, label]) => (
            <button key={id} className={`chip${filter === id ? ' active' : ''}`} onClick={() => setFilter(id!)}>{label}</button>
          ))}
        </div>
      </section>

      {groups.map((g) => (
        <section className="card" key={g.c}>
          <h4>{g.c}</h4>
          <ul className="packing-list">
            {g.items.map((i) => (
              <li key={i.id} className={i.checked ? 'done' : ''}>
                <label className="check">
                  <input type="checkbox" checked={i.checked} onChange={(e) => toggle(i, e.target.checked)} />
                  <span>
                    {i.text}
                    {i.assignee && <small className="muted"> · {name(i.assignee)}</small>}
                    {i.checked && i.checkedBy && <small className="muted"> · ✓ {name(i.checkedBy)}</small>}
                  </span>
                </label>
                {canEdit && <button className="btn btn-danger-ghost small" aria-label={`${i.text} entfernen`} onClick={() => run(`d-${i.id}`, () => api.del(`/api/packing/${i.id}`))}>✕</button>}
              </li>
            ))}
          </ul>
        </section>
      ))}

      {canEdit && (
        <section className="card">
          <h4>Hinzufügen</h4>
          <form
            className="packing-add"
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim()) void run('add', async () => { await api.post(`/api/trips/${tripId}/packing`, { text: text.trim(), category, assignee: assignee || null }); setText(''); });
            }}
          >
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder="z. B. Fernglas" aria-label="Neuer Eintrag" />
            <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Kategorie">{data.categories.map((c) => <option key={c}>{c}</option>)}</select>
            <select value={assignee} onChange={(e) => setAssignee(e.target.value)} aria-label="Für wen">
              <option value="">für alle</option>
              {detail.members.map((m) => <option key={m.userId} value={m.userId}>{m.displayName}</option>)}
            </select>
            <button className="btn btn-primary" disabled={!text.trim() || !!busy}>Hinzufügen</button>
          </form>
          <div className="row-buttons">
            <select value="" disabled={!!busy} onChange={(e) => e.target.value && run('tpl', () => api.post(`/api/trips/${tripId}/packing/template`, { template: e.target.value }))} aria-label="Vorlage">
              <option value="">Vorlage hinzufügen…</option>
              {data.templates.map((t) => <option key={t.id} value={t.id}>{t.label} ({t.count})</option>)}
            </select>
            {data.suggest && (
              <button className="btn" disabled={!!busy} onClick={() => run('ai', async () => setSuggestions((await api.post<{ suggestions: { text: string; category: string }[] }>(`/api/trips/${tripId}/packing/suggest`)).suggestions.map((s) => ({ ...s, pick: true }))))}>
                {busy === 'ai' ? 'KI denkt nach…' : '✨ Vorschläge der KI'}
              </button>
            )}
            {done > 0 && <button className="btn btn-ghost" disabled={!!busy} onClick={() => confirm('Alle Haken entfernen (z. B. für die Rückreise)?') && run('reset', () => api.post(`/api/trips/${tripId}/packing/reset`))}>Haken zurücksetzen</button>}
          </div>
          {suggestions && (
            <div className="stack">
              {suggestions.length === 0 ? (
                <p className="muted">Die KI hat nichts Neues gefunden.</p>
              ) : (
                <>
                  <p className="muted small-print">Vorschläge nach Reiseart, Orten, Dauer und Wetter. Nur die angehakten kommen auf die Liste.</p>
                  <ul className="packing-list">
                    {suggestions.map((s, n) => (
                      <li key={n}>
                        <label className="check">
                          <input type="checkbox" checked={s.pick} onChange={(e) => setSuggestions(suggestions.map((x, m) => (m === n ? { ...x, pick: e.target.checked } : x)))} />
                          <span>{s.text} <small className="muted">· {s.category}</small></span>
                        </label>
                      </li>
                    ))}
                  </ul>
                  <div className="row-buttons">
                    <button className="btn btn-primary" disabled={!!busy || !suggestions.some((s) => s.pick)} onClick={() => run('bulk', async () => { await api.post(`/api/trips/${tripId}/packing/bulk`, { items: suggestions.filter((s) => s.pick).map(({ text: t, category: c }) => ({ text: t, category: c })) }); setSuggestions(null); })}>
                      Angehakte hinzufügen
                    </button>
                    <button className="btn btn-ghost" onClick={() => setSuggestions(null)}>Verwerfen</button>
                  </div>
                </>
              )}
            </div>
          )}
        </section>
      )}
      <ErrorBox error={error} />
    </div>
  );
}
