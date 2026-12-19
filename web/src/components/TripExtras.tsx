import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, errorMessage } from '../api.ts';
import type { EntryResponse, Info, TripDetail, UserSettings } from '../types.ts';
import { ErrorBox, Field, Modal } from './ui.tsx';

// ---------------------------------------------------------------------------
// Ready for the trip?
// ---------------------------------------------------------------------------

interface ReadinessPoint { code: string; level: 'error' | 'warning' | 'info'; title: string; text: string; count: number; target: string }
interface Readiness { start: string | null; daysLeft: number | null; points: ReadinessPoint[] }

/** Shown above the timeline of a trip that has not started yet: what is still open, with where to go. */
export function ReadinessPanel({ tripId, version, onGo }: { tripId: string; version: string; onGo: (target: string) => void }) {
  const [r, setR] = useState<Readiness | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    api.get<Readiness>(`/api/trips/${tripId}/readiness`).then(setR).catch(() => {});
  }, [tripId, version]);
  if (!r || r.daysLeft === null || r.daysLeft < 0) return null;
  const serious = r.points.filter((p) => p.level !== 'info').length;
  // The finished entry checklist is a reminder, not something open.
  const openCount = r.points.filter((p) => p.code !== 'entry').length;
  const when = r.daysLeft === 0 ? 'heute' : r.daysLeft === 1 ? 'morgen' : `in ${r.daysLeft} Tagen`;
  return (
    <section className={`card readiness${serious ? ' has-open' : ''}`}>
      <button className="readiness-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span>{openCount === 0 ? '✅' : serious ? '🧳' : '💡'} <strong>Bereit für die Reise?</strong> Abreise {when}</span>
        <span className="muted">{openCount === 0 ? 'alles erledigt' : `${openCount} offen`} {open ? '▴' : '▾'}</span>
      </button>
      {open && r.points.length > 0 && (
        <ul className="plain-list readiness-list">
          {r.points.map((p) => (
            <li key={p.code} className={`lvl-${p.level}`}>
              <button className="link-like" onClick={() => onGo(p.target)}>
                <strong>{p.code === 'entry' ? '🛂 ' : ''}{p.title}{p.count > 1 ? ` (${p.count})` : ''}</strong>
              </button>
              {p.text && <small className="muted"> · {p.text}</small>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Cost interview: one question at a time
// ---------------------------------------------------------------------------

interface CostQuestion {
  target: 'item' | 'cruise';
  id: string;
  type: string;
  title: string;
  date: string | null;
  missing: ('cost' | 'currency' | 'paymentStatus' | 'dueDate')[];
  current: { cost: number | null; currency: string | null; paymentStatus: string | null; paidAmount: number | null; dueDate: string | null };
  provider: string | null;
  confirmation: string | null;
}

const STATUS = [['open', 'offen'], ['deposit', 'angezahlt'], ['paid', 'bezahlt']] as const;

export function CostInterview({ detail, onClose, onSaved }: { detail: TripDetail; onClose: () => void; onSaved: () => void }) {
  const [questions, setQuestions] = useState<CostQuestion[] | null>(null);
  const [n, setN] = useState(0);
  const [cost, setCost] = useState('');
  const [currency, setCurrency] = useState('');
  const [status, setStatus] = useState('');
  const [paid, setPaid] = useState('');
  const [due, setDue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(0);

  useEffect(() => {
    api.get<{ questions: CostQuestion[] }>(`/api/trips/${detail.trip.id}/costs/interview`).then((r) => setQuestions(r.questions)).catch((e) => setError(errorMessage(e)));
  }, [detail.trip.id]);

  const q = questions?.[n];
  const lastCurrency = questions?.map((x) => x.current.currency).find(Boolean) ?? 'EUR';
  const reset = useCallback((x: CostQuestion | undefined) => {
    setCost(x?.current.cost != null ? String(x.current.cost) : '');
    setCurrency(x?.current.currency ?? '');
    setStatus(x?.current.paymentStatus ?? '');
    setPaid(x?.current.paidAmount != null ? String(x.current.paidAmount) : '');
    setDue(x?.current.dueDate ?? '');
    setError(null);
  }, []);
  useEffect(() => reset(q), [q, reset]);

  const next = () => setN((i) => i + 1);
  const url = (x: CostQuestion) => (x.target === 'cruise' ? `/api/cruises/${x.id}` : `/api/items/${x.id}`);
  const save = async (body: Record<string, unknown>) => {
    if (!q) return;
    setBusy(true);
    setError(null);
    try {
      await api.patch(url(q), body);
      setSaved((s) => s + 1);
      next();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const answer = () => {
    const num = (s: string) => (s.trim() === '' ? null : Number(s.replace(',', '.')));
    const c = num(cost);
    if (c !== null && (Number.isNaN(c) || c < 0)) return setError('Bitte einen Betrag eingeben, z. B. 189,50.');
    void save({
      cost: c,
      currency: currency.trim().toUpperCase() || null,
      paymentStatus: status || null,
      paidAmount: status === 'deposit' ? num(paid) : null,
      dueDate: status === 'open' || status === 'deposit' ? due || null : null,
    });
  };
  /** Paid as part of another booking, or no cost at all / did not take place: not asked again, not listed as "without price". */
  const mark = async (key: 'costIncluded' | 'costNone') => {
    if (!q || q.target !== 'item') return;
    const item = detail.items.find((i) => i.id === q.id);
    await save({ details: { ...(item?.details ?? {}), [key]: true } });
  };
  const close = () => {
    if (saved) onSaved();
    onClose();
  };

  const kindLabel: Record<string, string> = { cruise: 'Kreuzfahrt', flight: 'Flug', train: 'Zug', bus: 'Bus', ferry: 'Fähre', transfer: 'Transfer', car_rental: 'Mietwagen', parking: 'Parkplatz', hotel: 'Unterkunft', excursion: 'Landausflug' };

  return (
    <Modal
      title="Kosten-Interview"
      onClose={close}
      footer={
        q ? (
          <>
            <button className="btn btn-ghost" onClick={next} disabled={busy}>Überspringen</button>
            {q.target === 'item' && q.missing.includes('cost') && <button className="btn" onClick={() => mark('costIncluded')} disabled={busy}>In anderem Preis enthalten</button>}
            {q.missing.includes('cost') && (
              <button
                className="btn"
                disabled={busy}
                // A cruise has no markers: "no cost" is 0, paid, in the usual currency.
                onClick={() => (q.target === 'item' ? mark('costNone') : save({ cost: 0, currency: q.current.currency ?? lastCurrency, paymentStatus: 'paid', paidAmount: null, dueDate: null }))}
              >
                Keine Kosten / nicht stattgefunden
              </button>
            )}
            <button className="btn btn-primary" onClick={answer} disabled={busy}>Speichern und weiter</button>
          </>
        ) : (
          <button className="btn btn-primary" onClick={close}>Fertig</button>
        )
      }
    >
      {!questions ? (
        <p className="muted">Lädt…</p>
      ) : !q ? (
        <p>{questions.length === 0 ? 'Alle Kosten sind vollständig.' : `Durch: ${saved} von ${questions.length} beantwortet. Übersprungenes fragt das Interview beim nächsten Mal wieder.`}</p>
      ) : (
        <div className="stack">
          <p className="muted small-print">Frage {n + 1} von {questions.length}</p>
          <h3 style={{ margin: 0 }}>{kindLabel[q.type] ?? q.type}: {q.title}</h3>
          <p className="muted">{[q.date?.split('-').reverse().join('.'), q.provider, q.confirmation ? `Buchung ${q.confirmation}` : null].filter(Boolean).join(' · ')}</p>
          {q.missing.includes('cost') && (
            <Field label="Was hat das gekostet?">
              <input inputMode="decimal" autoFocus value={cost} onChange={(e) => setCost(e.target.value)} placeholder="z. B. 189,50" />
            </Field>
          )}
          {(q.missing.includes('currency') || q.missing.includes('cost')) && (
            <Field label="Währung">
              <div className="row-buttons">
                {[...new Set([lastCurrency, 'EUR', 'CHF', 'USD'])].map((c) => <button key={c} type="button" className={`chip${currency === c ? ' active' : ''}`} onClick={() => setCurrency(c)}>{c}</button>)}
                <input style={{ width: '6em' }} value={currency} onChange={(e) => setCurrency(e.target.value)} placeholder="andere" maxLength={3} />
              </div>
            </Field>
          )}
          {(q.missing.includes('paymentStatus') || q.missing.includes('cost') || q.missing.includes('dueDate')) && (
            <Field label="Schon bezahlt?">
              <div className="row-buttons">
                {STATUS.map(([v, l]) => <button key={v} type="button" className={`chip${status === v ? ' active' : ''}`} onClick={() => setStatus(v)}>{l}</button>)}
              </div>
            </Field>
          )}
          {status === 'deposit' && <Field label="Bereits gezahlt"><input inputMode="decimal" value={paid} onChange={(e) => setPaid(e.target.value)} /></Field>}
          {(status === 'open' || status === 'deposit') && <Field label="Fällig am (optional)"><input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></Field>}
        </div>
      )}
      <ErrorBox error={error} />
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Copy as template, emergency page, printable review
// ---------------------------------------------------------------------------

export function CopyTripDialog({ detail, onClose }: { detail: TripDetail; onClose: () => void }) {
  const navigate = useNavigate();
  const [title, setTitle] = useState(`${detail.trip.title} (Kopie)`);
  const [start, setStart] = useState('');
  const [packing, setPacking] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const copy = async () => {
    if (!start) return setError('Bitte das neue Startdatum wählen.');
    setBusy(true);
    try {
      const r = await api.post<{ tripId: string }>(`/api/trips/${detail.trip.id}/copy`, { title, startDate: start, packing });
      navigate(`/trips/${r.tripId}`);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <Modal title="Als Vorlage für eine neue Reise" onClose={onClose} footer={<button className="btn btn-primary" onClick={copy} disabled={busy}>{busy ? 'Kopiert…' : 'Neue Reise anlegen'}</button>}>
      <p className="muted">Alle Einträge, Route und Zusatzinfos werden auf das neue Datum verschoben. Preise, Zahlungen, Buchungsnummern, Gate, Sitzplätze, Kabine, Dokumente und Mitreisende werden nicht übernommen.</p>
      <Field label="Name"><input value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
      <Field label="Erster Tag der neuen Reise"><input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
      <label className="check"><input type="checkbox" checked={packing} onChange={(e) => setPacking(e.target.checked)} /> Packliste übernehmen (ohne Haken)</label>
      <ErrorBox error={error} />
    </Modal>
  );
}

interface Emergency {
  ships: { shipName: string; cruiseLine: string | null; cabin: string | null; bookingRef: string | null }[];
  sections: { title: string; subtitle: string | null; infos: Info[] }[];
  bookings: { title: string; provider: string | null; confirmation: string }[];
}

export function EmergencyDialog({ tripId, onClose }: { tripId: string; onClose: () => void }) {
  const [e, setE] = useState<Emergency | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.get<Emergency>(`/api/trips/${tripId}/emergency`).then(setE).catch((x) => setError(errorMessage(x)));
  }, [tripId]);
  const tel = (v: string) => `tel:${v.replace(/[^\d+]/g, '')}`;
  return (
    <Modal title="🆘 Notfall" onClose={onClose}>
      <ErrorBox error={error} />
      {e && (
        <div className="stack emergency">
          {e.ships.map((s) => (
            <p key={s.shipName}><strong>{s.shipName}</strong>{s.cruiseLine ? ` · ${s.cruiseLine}` : ''}{s.cabin ? ` · Kabine ${s.cabin}` : ''}{s.bookingRef ? ` · Buchung ${s.bookingRef}` : ''}</p>
          ))}
          {e.sections.length === 0 && <p className="muted">Keine Notruf- oder Telefonnummern an dieser Reise. Die KI ergänzt Notrufnummern des Landes beim Lesen von Buchungen; eigene trägst du als Zusatzinfo ein.</p>}
          {e.sections.map((s, n) => (
            <section key={n}>
              <h4>{s.title}{s.subtitle ? <small className="muted"> · {s.subtitle}</small> : null}</h4>
              <ul className="plain-list">
                {s.infos.map((i, m) => (
                  <li key={m}>
                    {i.kind === 'emergency' ? '🆘' : '☎️'} {i.label}: <a href={tel(i.value)}>{i.value}</a>
                    {i.source === 'ai' && <small className="muted"> · KI-Wissen, bitte prüfen</small>}
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {e.bookings.length > 0 && (
            <section>
              <h4>Buchungsnummern</h4>
              <ul className="plain-list">{e.bookings.map((b, n) => <li key={n}>{b.title}{b.provider ? ` (${b.provider})` : ''}: <strong>{b.confirmation}</strong></li>)}</ul>
            </section>
          )}
          <p className="muted small-print">Kartensperre (Deutschland, Schweiz): 116 116 · in der iPhone-App auch offline lesbar.</p>
        </div>
      )}
    </Modal>
  );
}

/** Opens the printable review (server HTML) in a new window; from there print or save as PDF. */
export async function openReport(tripId: string): Promise<void> {
  const win = window.open('', '_blank');
  const res = await api.raw('GET', `/api/trips/${tripId}/report`);
  const html = await res.text();
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  if (win) win.location.href = url;
  else window.location.href = url;
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// ---------------------------------------------------------------------------
// Entry requirements (1.6.0)
// ---------------------------------------------------------------------------

const TOPIC_LABEL: Record<string, string> = { passport: 'Ausweis', visa: 'Visum / Genehmigung', health: 'Gesundheit', customs: 'Zoll', transit: 'Transit', other: 'Sonstiges' };

/**
 * Checklist of entry requirements for the person's nationality: made by the AI with web search, every point with its source and
 * marked "bitte prüfen". Asks for the nationality first (stored in the personal settings).
 */
export function EntryDialog({ tripId, onClose }: { tripId: string; onClose: () => void }) {
  const [r, setR] = useState<EntryResponse | null>(null);
  const [nationality, setNationality] = useState('');
  const [passport, setPassport] = useState('');
  const [passportSaved, setPassportSaved] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api.get<EntryResponse>(`/api/trips/${tripId}/entry`).then((x) => {
    setR(x);
    if (x.nationality) setNationality(x.nationality);
    return x;
  }), [tripId]);
  useEffect(() => {
    load().catch((e) => setError(errorMessage(e)));
    api.get<UserSettings>('/api/me/settings').then((s) => {
      setPassport(s.passportExpiry ?? '');
      setPassportSaved(s.passportExpiry ?? '');
    }).catch(() => {});
  }, [load]);
  // Only the expiry date is stored (1.7.0); "Bereit für die Reise?" and a reminder warn if it is too short.
  const savePassport = async (value: string) => {
    setPassport(value);
    if (value === passportSaved || (value && !/^\d{4}-\d{2}-\d{2}$/.test(value))) return;
    try {
      await api.patch<UserSettings>('/api/me/settings', { passportExpiry: value || null });
      setPassportSaved(value);
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  // Poll while the check runs in the background.
  useEffect(() => {
    if (r?.check?.status !== 'pending') return;
    const t = setInterval(() => load().catch(() => {}), 4000);
    return () => clearInterval(t);
  }, [r?.check?.status, load]);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      if (nationality.trim() && nationality.trim() !== r?.nationality) await api.patch<UserSettings>('/api/me/settings', { nationality: nationality.trim() });
      setR(await api.post<EntryResponse>(`/api/trips/${tripId}/entry`, {}));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const c = r?.check;
  const byCountry = new Map<string, NonNullable<typeof c>['points']>();
  for (const p of c?.points ?? []) byCountry.set(p.country, [...(byCountry.get(p.country) ?? []), p]);
  return (
    <Modal title="🛂 Einreise" onClose={onClose}>
      {error && <ErrorBox error={error} />}
      {!r ? (
        <p className="muted">Lädt…</p>
      ) : (
        <div className="stack">
          <Field label="Staatsangehörigkeit">
            <input value={nationality} onChange={(e) => setNationality(e.target.value)} placeholder="z. B. Schweiz" maxLength={60} />
          </Field>
          <Field label="Mein Pass gültig bis">
            <input type="date" value={passport} onChange={(e) => void savePassport(e.target.value)} />
          </Field>
          <small className="muted">Nur das Ablaufdatum, keine Passnummer. Gilt der Pass keine 6 Monate über das Reiseende hinaus, warnt „Bereit für die Reise?“.</small>
          {c?.status === 'pending' && <p className="muted">Die KI sucht auf offiziellen Seiten (Außenministerium, Botschaften). Das dauert ein bis zwei Minuten…</p>}
          {c?.status === 'failed' && <ErrorBox error={c.error ?? 'Die Prüfung ist fehlgeschlagen.'} />}
          {c?.status === 'done' && (
            <>
              {r.stale && <p className="badge warn">Die Orte der Reise haben sich geändert. Bitte neu prüfen.</p>}
              {c.summary && <p>{c.summary}</p>}
              {[...byCountry.entries()].map(([country, points]) => (
                <section key={country}>
                  <h3>{country}</h3>
                  <ul className="plain-list">
                    {points.map((p, i) => (
                      <li key={i} className="entry-point">
                        <strong>{p.title}</strong> <span className="badge small">{TOPIC_LABEL[p.topic] ?? p.topic}</span> <span className="badge small warn">bitte prüfen</span>
                        <p className="small-print">{p.text}</p>
                        <a className="small-print" href={p.source.url} target="_blank" rel="noreferrer">Quelle: {p.source.title || p.source.url}</a>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
              <p className="muted small-print">Stand {c.finishedAt ? new Date(c.finishedAt).toLocaleDateString('de-CH') : ''}{c.model ? `, ${c.model}` : ''}. Einreiseregeln ändern sich: Vor der Reise auf der verlinkten Seite nachsehen.</p>
            </>
          )}
          {!r.available && <p className="muted small-print">Dafür braucht es eine KI mit Websuche (Claude, ChatGPT oder Gemini, Einstellungen → KI und Dokumente).</p>}
          <div className="row">
            <button className="btn btn-primary" onClick={start} disabled={busy || !r.available || c?.status === 'pending' || nationality.trim().length < 2}>
              {c?.status === 'done' || c?.status === 'failed' ? 'Neu prüfen' : 'Einreise prüfen'}
            </button>
            <button className="btn" onClick={onClose}>Schließen</button>
          </div>
          <p className="privacy-note">An die KI gehen nur Staatsangehörigkeit, Orte und Daten der Reise, keine Namen und Buchungsnummern.</p>
        </div>
      )}
    </Modal>
  );
}
