import { useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '../api.ts';
import { costKindInfo, fmtDate, fmtMoney, paymentLabel, todayIso } from '../format.ts';
import type { Attachment, Claim, CostEntry, Cruise, Item, TripCosts, TripDetail, UserSettings } from '../types.ts';
import { Empty, ErrorBox, Spinner } from './ui.tsx';

interface Props {
  detail: TripDetail;
  onOpenItem: (item: Item) => void;
  onOpenCruise: (cruise: Cruise) => void;
  /** Receipt photo (1.6.0): only for editors with AI. */
  canEdit?: boolean;
  /** Compensation can be ticked off after the trip, when the view mode locks everything else. */
  canClaim?: boolean;
  aiEnabled?: boolean;
  onReview?: (attachmentId: string) => void;
}

/** Currencies offered for the approximate total; the trip's own currencies come first. */
const COMMON_CURRENCIES = ['CHF', 'EUR', 'USD', 'GBP', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'JPY', 'CAD', 'AUD'];

/**
 * Cost overview of a trip. The numbers come from the server (GET /api/trips/:id/costs), so web and iOS agree.
 * Currencies are never added up or converted; amounts without currency are listed apart.
 */
export function CostsTab({ detail, onOpenItem, onOpenCruise, canEdit, canClaim, aiEnabled, onReview }: Props) {
  const [costs, setCosts] = useState<TripCosts | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const tripId = detail.trip.id;
  const version = detail.trip.updatedAt;

  useEffect(() => {
    let alive = true;
    api
      .get<TripCosts>(`/api/trips/${tripId}/costs`)
      .then((c) => alive && setCosts(c))
      .catch((err) => alive && setError(errorMessage(err)));
    return () => {
      alive = false;
    };
  }, [tripId, version, reload]);

  if (error) return <ErrorBox error={error} />;
  if (!costs) return <Spinner />;

  const receipt = canEdit && aiEnabled && onReview ? <ReceiptButton tripId={tripId} onReview={onReview} /> : null;
  const converter = <HomeCurrency costs={costs} onChanged={() => setReload((n) => n + 1)} />;

  const open = (source: 'item' | 'cruise', id: string) => {
    if (source === 'cruise') {
      const c = detail.cruises.find((x) => x.id === id);
      if (c) onOpenCruise(c);
    } else {
      const i = detail.items.find((x) => x.id === id);
      if (i) onOpenItem(i);
    }
  };
  const byId = new Map(costs.entries.map((e) => [e.id, e]));
  const today = todayIso();

  const claims = costs.claims?.length ? <Claims tripId={tripId} claims={costs.claims} canEdit={!!canClaim} onChanged={() => setReload((n) => n + 1)} /> : null;

  if (costs.entries.length === 0) {
    return (
      <div className="stack">
        {receipt}
        {claims}
        <Empty icon="💶" title="Noch keine Preise erfasst">
          <p>Trage bei Einträgen und bei der Kreuzfahrt Kosten und Währung ein, dann erscheint hier die Übersicht je Währung und Art, mit bezahlt und offen.</p>
        </Empty>
        <MissingPrices costs={costs} detail={detail} onOpen={open} />
      </div>
    );
  }

  return (
    <div className="stack costs">
      {receipt}
      {claims}
      {converter}
      {costs.currencies.map((c) => (
        <section className="card" key={c.currency}>
          <div className="cost-head">
            <h3>{c.currency}</h3>
            <strong className="cost-total">{fmtMoney(c.total, c.currency)}</strong>
          </div>
          <div className="cost-split">
            <span>bezahlt <strong>{fmtMoney(c.paid, c.currency)}</strong></span>
            <span className={c.open > 0 ? 'cost-open' : ''}>offen <strong>{fmtMoney(c.open, c.currency)}</strong></span>
          </div>
          {c.unstated > 0 && (
            <p className="muted small-print">
              {c.unstated === 1 ? '1 Betrag hat' : `${c.unstated} Beträge haben`} keine Angabe zur Zahlung und {c.unstated === 1 ? 'zählt' : 'zählen'} als offen.
            </p>
          )}
          <div className="cost-groups">
            {c.groups.map((g) => {
              const info = costKindInfo(g.kind, g.count);
              return (
                <details key={g.kind} className="cost-group">
                  <summary>
                    <span className="cost-label"><span aria-hidden>{info.icon}</span> {info.label} <span className="muted">({g.count})</span></span>
                    <span className="cost-amount">{fmtMoney(g.total, c.currency)}</span>
                  </summary>
                  <ul className="cost-list">
                    {g.entryIds.map((id) => byId.get(id)).filter((e): e is CostEntry => !!e).map((e) => (
                      <CostRow key={e.id} entry={e} onOpen={() => open(e.source, e.id)} />
                    ))}
                  </ul>
                </details>
              );
            })}
          </div>
        </section>
      ))}

      {costs.due.length > 0 && (
        <section className="card">
          <h3>Noch zu zahlen</h3>
          <ul className="cost-list">
            {costs.due.map((e) => (
              <li key={e.id}>
                <button className="cost-row cost-row-due" onClick={() => open(e.source, e.id)}>
                  <span className="cost-title">
                    {e.title}
                    <small className={`cost-due${e.dueDate! < today ? ' overdue' : ''}`}>{e.dueDate! < today ? 'überfällig seit ' : 'bis '}{fmtDate(e.dueDate)}</small>
                  </span>
                  <span className="cost-amount">{fmtMoney(e.open, e.currency)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {costs.withoutCurrency.length > 0 && (
        <section className="card">
          <h3>Ohne Währung</h3>
          <p className="muted small-print">Diese Beträge sind in keiner Summe enthalten. Trage die Währung nach, dann zählen sie mit.</p>
          <ul className="cost-list">
            {costs.withoutCurrency.map((e) => <CostRow key={e.id} entry={e} onOpen={() => open(e.source, e.id)} />)}
          </ul>
        </section>
      )}

      <MissingPrices costs={costs} detail={detail} onOpen={open} />
    </div>
  );
}

function CostRow({ entry: e, onOpen }: { entry: CostEntry; onOpen: () => void }) {
  return (
    <li>
      <button className="cost-row" onClick={onOpen}>
        <span className="cost-date muted">{e.date ? fmtDate(e.date, { day: 'numeric', month: 'short' }) : ''}</span>
        <span className="cost-title">
          {e.title}
          <span className={`badge small pay-${e.paymentStatus ?? 'none'}`}>
            {e.paymentStatus === 'deposit' ? `angezahlt ${fmtMoney(e.paid, e.currency)}` : paymentLabel(e.paymentStatus)}
          </span>
        </span>
        <span className="cost-amount">{fmtMoney(e.cost, e.currency)}</span>
      </button>
    </li>
  );
}

function MissingPrices({ costs, detail, onOpen }: { costs: TripCosts; detail: TripDetail; onOpen: (source: 'item' | 'cruise', id: string) => void }) {
  if (costs.missingPrice.length === 0) return null;
  const title = (id: string) => detail.items.find((i) => i.id === id)?.title ?? detail.cruises.find((c) => c.id === id)?.shipName ?? '';
  return (
    <section className="card">
      <h3>Ohne Preis</h3>
      <p className="muted small-print">Gebuchte Leistungen, bei denen noch kein Preis steht.</p>
      <div className="cost-groups">
        {costs.missingPrice.map((m) => {
          const info = costKindInfo(m.kind, m.count);
          return (
            <details key={m.kind} className="cost-group">
              <summary>
                <span className="cost-label"><span aria-hidden>{info.icon}</span> {info.label}</span>
                <span className="cost-amount muted">{m.count}</span>
              </summary>
              <ul className="cost-list">
                {m.entryIds.map((id) => (
                  <li key={id}>
                    <button className="cost-row" onClick={() => onOpen(m.kind === 'cruise' ? 'cruise' : 'item', id)}>
                      <span className="cost-title">{title(id)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          );
        })}
      </div>
    </section>
  );
}

/**
 * Photo of a receipt (1.6.0): uploaded with ?receipt=1, the AI proposes one spending entry with amount, currency and date, which is
 * reviewed like any document before anything is saved.
 */
function ReceiptButton({ tripId, onReview }: { tripId: string; onReview: (attachmentId: string) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const r = await api.post<{ attachment: Attachment }>(`/api/trips/${tripId}/documents?receipt=1`, fd);
      if (r.attachment.analysisStatus === 'done') onReview(r.attachment.id);
      else setError(r.attachment.analysisError ?? 'Der Beleg konnte nicht gelesen werden. Er liegt unter Dokumente.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
      if (ref.current) ref.current.value = '';
    }
  };
  return (
    <section className="card receipt">
      <input ref={ref} type="file" accept="image/*,application/pdf" capture="environment" hidden onChange={(e) => send(e.target.files?.[0])} />
      <button className="btn btn-primary" onClick={() => ref.current?.click()} disabled={busy}>{busy ? 'Beleg wird gelesen…' : '🧾 Ausgabe per Foto'}</button>
      <p className="muted small-print">Kassenbeleg fotografieren: Die KI liest Betrag, Währung, Datum und Geschäft. Du prüfst den Vorschlag, bevor er gespeichert wird.</p>
      {error && <ErrorBox error={error} />}
    </section>
  );
}

/** Approximate total in one currency (ECB rates); the choice is a personal setting. */
function HomeCurrency({ costs, onChanged }: { costs: TripCosts; onChanged: () => void }) {
  const [home, setHome] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    api.get<UserSettings>('/api/me/settings').then((s) => setHome(s.homeCurrency ?? null)).catch(() => setHome(null));
  }, []);
  if (home === undefined || (costs.currencies.length < 2 && !home)) return null;
  const choose = async (v: string) => {
    const next = v || null;
    setHome(next);
    await api.patch('/api/me/settings', { homeCurrency: next }).catch(() => {});
    onChanged();
  };
  const options = [...new Set([...costs.currencies.map((c) => c.currency), ...COMMON_CURRENCIES])];
  const c = costs.converted;
  return (
    <section className="card">
      <div className="cost-head">
        <h3>Alles zusammen</h3>
        <select value={home ?? ''} onChange={(e) => choose(e.target.value)} aria-label="Währung für die Summe">
          <option value="">nicht umrechnen</option>
          {options.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      </div>
      {c ? (
        <>
          <p><strong className="cost-total">ca. {fmtMoney(c.total, c.currency)}</strong></p>
          <div className="cost-split">
            <span>bezahlt <strong>ca. {fmtMoney(c.paid, c.currency)}</strong></span>
            <span className={c.open > 0 ? 'cost-open' : ''}>offen <strong>ca. {fmtMoney(c.open, c.currency)}</strong></span>
          </div>
          <p className="muted small-print">
            Umgerechnet mit den Referenzkursen der EZB vom {fmtDate(c.rateDate)}. Der Kurs der Bank oder Karte weicht ab.
            {c.missing.length > 0 && ` Ohne Kurs und nicht enthalten: ${c.missing.join(', ')}.`}
          </p>
        </>
      ) : home ? (
        <p className="muted small-print">{costs.convertError ?? `Alle Beträge sind schon in ${home}.`}</p>
      ) : (
        <p className="muted small-print">Mehrere Währungen: Wähle eine Währung, dann zeigt die App die ungefähre Summe.</p>
      )}
    </section>
  );
}

/** Possible compensation after a late arrival (1.11.0): stays open until ticked off or dropped. */
function Claims({ tripId, claims, canEdit, onChanged }: { tripId: string; claims: Claim[]; canEdit: boolean; onChanged: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const set = async (c: Claim, status: Claim['status']) => {
    setError(null);
    try {
      await api.put(`/api/trips/${tripId}/claims/${c.itemId}`, { status });
      onChanged();
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <section className="card">
      <h3>Entschädigung</h3>
      {claims.map((c) => (
        <div key={c.itemId} className="claim">
          <strong>{c.name}</strong> <span className="muted">{fmtDate(c.date)}</span> <span className={`badge small pay-${c.status === 'done' ? 'paid' : 'open'}`}>{c.status === 'done' ? 'erledigt' : 'offen'}</span>
          {c.status !== 'done' && <p className="muted small-print">{c.text}{c.deadline ? ` Spätestens bis ${fmtDate(c.deadline)}.` : ''}</p>}
          {canEdit && (
            <div className="row-buttons">
              {c.status === 'done' ? (
                <button className="btn btn-ghost" onClick={() => set(c, 'open')}>Wieder öffnen</button>
              ) : (
                <>
                  <button className="btn btn-primary" onClick={() => set(c, 'done')}>Erledigt</button>
                  <button className="btn btn-ghost" onClick={() => confirm('Entschädigung nicht mehr anzeigen?') && set(c, 'dismissed')}>Kein Anspruch</button>
                </>
              )}
            </div>
          )}
        </div>
      ))}
      {error && <ErrorBox error={error} />}
    </section>
  );
}
