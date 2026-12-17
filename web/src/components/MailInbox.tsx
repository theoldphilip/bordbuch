import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, errorMessage } from '../api.ts';
import type { TripSummary } from '../types.ts';
import { ErrorBox } from './ui.tsx';

export interface InboxMail {
  id: string;
  source?: 'mail' | 'share';
  subject: string;
  receivedAt: string;
  status: 'analyzed' | 'stored' | 'failed' | 'pending';
  error: string | null;
  files: string[];
  summary: string | null;
  proposals: number;
  suggestedTripTitle: string | null;
  cruise: boolean;
  candidates: { id: string; title: string }[];
}

const when = (iso: string) => new Date(iso).toLocaleString('de-CH', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

/**
 * Booking mails the server could not put into a trip by itself: choose the trip, start a new trip from it, or
 * delete it. Shown on the trips page only when there is something to do.
 */
export function MailInbox({ trips, onChanged }: { trips: TripSummary[]; onChanged: () => void }) {
  const navigate = useNavigate();
  const [mails, setMails] = useState<InboxMail[]>([]);
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api.get<InboxMail[]>('/api/mail/inbox').then(setMails).catch(() => setMails([]));
  }, []);
  useEffect(() => {
    load();
    const onVisible = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [load]);

  if (mails.length === 0) return null;
  const editable = trips.filter((t) => t.role !== 'viewer' && !t.archived);

  const act = async (m: InboxMail, fn: () => Promise<{ tripId: string; documentId: string } | null>) => {
    setBusy(m.id);
    setError(null);
    try {
      const res = await fn();
      if (res) navigate(`/trips/${res.tripId}`, { state: m.status === 'analyzed' ? { reviewQueue: [res.documentId] } : null });
      else {
        load();
        onChanged();
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="card mail-inbox">
      <h2 className="section-title">📥 Posteingang ({mails.length})</h2>
      <p className="muted small-print">Weitergeleitete Buchungsmails und vom iPhone geteilte Dokumente, die keiner Reise eindeutig zugeordnet werden konnten.</p>
      <ul className="plain-list">
        {mails.map((m) => {
          const options = m.candidates.length ? [...m.candidates, ...editable.filter((t) => !m.candidates.some((c) => c.id === t.id))] : editable;
          const selected = choice[m.id] ?? m.candidates[0]?.id ?? '';
          return (
            <li key={m.id} className="mail-item">
              <div>
                <span aria-hidden>{m.source === 'share' ? '📎' : '📧'}</span> <strong>{m.subject}</strong> <small className="muted">{when(m.receivedAt)}</small>
              </div>
              <div className="muted small-print">
                {m.status === 'analyzed' && `${m.summary ?? ''} · ${m.proposals} ${m.proposals === 1 ? 'Vorschlag' : 'Vorschläge'}`}
                {m.status === 'stored' && 'Nicht von der KI gelesen (KI aus).'}
                {m.status === 'failed' && <span className="text-error">Nicht gelesen: {m.error}</span>}
                {m.status === 'pending' && 'Wird gerade gelesen…'}
                {m.candidates.length > 1 && ` · passt zu ${m.candidates.length} Reisen`}
                {' · '}
                {m.files.join(', ')}
              </div>
              {m.status !== 'pending' && (
                <div className="row-buttons">
                  {options.length > 0 && (
                    <>
                      <select value={selected} onChange={(e) => setChoice({ ...choice, [m.id]: e.target.value })} disabled={busy === m.id} aria-label="Reise wählen">
                        <option value="">Reise wählen…</option>
                        {options.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
                      </select>
                      <button className="btn btn-primary small" disabled={!selected || busy === m.id} onClick={() => act(m, () => api.post(`/api/mail/inbox/${m.id}/assign`, { tripId: selected }))}>Zuordnen</button>
                    </>
                  )}
                  <button className="btn small" disabled={busy === m.id} onClick={() => act(m, () => api.post(`/api/mail/inbox/${m.id}/new-trip`, {}))}>
                    + Neue Reise{m.suggestedTripTitle ? ` „${m.suggestedTripTitle}“` : ''}
                  </button>
                  <button className="btn btn-danger-ghost small" disabled={busy === m.id} onClick={() => confirm(`„${m.subject}“ löschen?`) && act(m, async () => { await api.del(`/api/mail/inbox/${m.id}`); return null; })}>Löschen</button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <ErrorBox error={error} />
    </section>
  );
}
