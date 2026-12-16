import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.ts';

interface Hit { tripId: string; tripTitle: string; archived: boolean; kind: string; id: string; title: string; snippet: string; date: string | null }
const KIND: Record<string, string> = { trip: '🧭 Reise', item: '📌 Eintrag', cruise: '🚢 Kreuzfahrt', day: '⚓ Hafentag', document: '📎 Dokument', packing: '🧳 Packliste' };

/** Search over all own trips (archive included): booking numbers, hotels, ports, documents, packing list. */
export function TripSearch() {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Hit[] | null>(null);
  useEffect(() => {
    if (q.trim().length < 2) return setHits(null);
    const t = setTimeout(() => {
      api.get<{ hits: Hit[] }>(`/api/search?q=${encodeURIComponent(q.trim())}`).then((r) => setHits(r.hits)).catch(() => setHits([]));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <div className="trip-search">
      <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Suchen: Buchungsnummer, Hotel, Hafen, Dokument …" aria-label="In allen Reisen suchen" />
      {hits && (
        <ul className="plain-list search-hits">
          {hits.length === 0 && <li className="muted">Nichts gefunden.</li>}
          {hits.map((h) => (
            <li key={`${h.kind}-${h.id}`}>
              <Link to={`/trips/${h.tripId}`}>
                <small className="muted">{KIND[h.kind] ?? h.kind} · {h.tripTitle}{h.archived ? ' (Archiv)' : ''}{h.date ? ` · ${h.date.split('-').reverse().join('.')}` : ''}</small>
                <div><strong>{h.title}</strong></div>
                {h.snippet && h.snippet !== h.title && <small>{h.snippet}</small>}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface Stats {
  trips: number;
  kinds: Record<string, number>;
  nights: number;
  cruiseNights: number;
  seaDays: number;
  hotelNights: number;
  flights: number;
  trains: number;
  ports: number;
  countries: string[];
  topPorts: { name: string; visits: number }[];
  byYear: { year: string; trips: number; nights: number; costs: Record<string, number> }[];
}

/** Numbers over all trips, archive included. */
export function TripStats() {
  const [s, setS] = useState<Stats | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (open && !s) api.get<Stats>('/api/stats').then(setS).catch(() => {});
  }, [open, s]);
  return (
    <details className="stats" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary className="section-title">📊 Statistik</summary>
      {s && (
        <div className="stack">
          <div className="stat-tiles">
            {[
              [s.trips, 'Reisen'], [s.nights, 'Nächte unterwegs'], [s.cruiseNights, 'Nächte an Bord'], [s.seaDays, 'Seetage'],
              [s.ports, 'Häfen'], [s.countries.length, 'Länder'], [s.flights, 'Flüge'], [s.hotelNights, 'Hotelnächte'],
            ].map(([v, l]) => <div key={l as string}><strong>{v}</strong><small>{l}</small></div>)}
          </div>
          {s.countries.length > 0 && <p className="muted">Länder: {s.countries.join(', ')}</p>}
          {s.topPorts.length > 0 && <p className="muted">Häufigste Häfen: {s.topPorts.slice(0, 5).map((p) => `${p.name} (${p.visits})`).join(', ')}</p>}
          <ul className="plain-list">
            {s.byYear.map((y) => (
              <li key={y.year}><strong>{y.year}</strong>: {y.trips} {y.trips === 1 ? 'Reise' : 'Reisen'}, {y.nights} Nächte{Object.keys(y.costs).length ? ` · ${Object.entries(y.costs).map(([c, v]) => `${v.toLocaleString('de-CH', { maximumFractionDigits: 0 })} ${c}`).join(', ')}` : ''}</li>
            ))}
          </ul>
          <p className="muted small-print">Über alle deine Reisen, auch im Archiv. Kosten je Währung, nicht umgerechnet.</p>
        </div>
      )}
    </details>
  );
}
