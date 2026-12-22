import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode, type FormEvent, Fragment } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { AiImportDialog } from '../components/AiImportDialog.tsx';
import { PackingTab } from '../components/PackingTab.tsx';
import { CopyTripDialog, CostInterview, EmergencyDialog, EntryDialog, openReport, ReadinessPanel } from '../components/TripExtras.tsx';
import { api, errorMessage } from '../api.ts';
import { useAuth } from '../App.tsx';
import {
  ROLE_LABELS,
  todayIso,
  addDays,
  dayKindInfo,
  endLabel,
  fmtDate,
  fmtDayHeader,
  fmtRange,
  fmtSize,
  itemSubtitle,
  itemTypeInfo,
  placeLine,
  localToInstant,
  todayIn,
  tripKindInfo,
  tzLabel,
} from '../format.ts';
import type { Attachment, Cruise, CruiseDay, FlightLive, TrainLive, TrainTransfer, LiveBuffer, Item, ItemType, Role, Timeline, TimelineEntry, TimelinePhase, TimelineWarning, TripDetail, User, TripKind, DocSearchResponse } from '../types.ts';

/** Live flight status by item id, shown in the flight entries of the timeline. */
const FlightLiveContext = createContext<Record<string, FlightLive>>({});
const TrainLiveContext = createContext<Record<string, TrainLive>>({});
const BufferContext = createContext<Record<string, LiveBuffer>>({});
const TransferContext = createContext<Record<string, TrainTransfer>>({});

/** Weather by date (Open-Meteo), shown next to the day header. */
interface DayWeather { date: string; place: string; icon: string; text: string; tMax: number | null; tMin: number | null; rain: number | null; wind: number | null }
const WeatherContext = createContext<Record<string, DayWeather>>({});
import { Empty, ErrorBox, Field, Modal, Spinner } from '../components/ui.tsx';
import { ItemForm } from '../components/ItemForm.tsx';
import { KindPicker } from '../components/KindPicker.tsx';
import { useNow } from '../hooks/useNow.ts';
import { TripReviewDialog } from '../components/TripReviewDialog.tsx';
import { DocReview } from '../components/DocReview.tsx';
import { CruiseDayForm, CruiseForm } from '../components/CruiseForms.tsx';
import { CostsTab } from '../components/CostsTab.tsx';

type Tab = 'timeline' | 'cruise' | 'costs' | 'packing' | 'docs' | 'share';

type Dialog =
  | { kind: 'item'; item?: Item; type?: ItemType; date?: string; cruiseDayId?: string }
  | { kind: 'cruise'; cruise?: Cruise }
  | { kind: 'day'; cruise: Cruise; day?: CruiseDay }
  | { kind: 'trip' }
  | { kind: 'review'; attachmentId: string }
  | { kind: 'tripreview' }
  | null;

export function TripPage() {
  const { tripId } = useParams<{ tripId: string }>();
  const [detail, setDetail] = useState<TripDetail | null>(null);
  const [timeline, setTimeline] = useState<Timeline | null>(null);
  const [flightLive, setFlightLive] = useState<Record<string, FlightLive>>({});
  const [trainLive, setTrainLive] = useState<Record<string, TrainLive>>({});
  const [buffers, setBuffers] = useState<Record<string, LiveBuffer>>({});
  const [transfers, setTransfers] = useState<Record<string, TrainTransfer>>({});
  const [weather, setWeather] = useState<Record<string, DayWeather>>({});
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('timeline');
  const [dialog, setDialog] = useState<Dialog>(null);
  const [extra, setExtra] = useState<null | 'interview' | 'copy' | 'emergency' | 'entry'>(null);
  const [queue, setQueue] = useState<string[]>([]);
  const [queueTotal, setQueueTotal] = useState(0);
  const [aiEnabled, setAiEnabled] = useState(false);
  const [canReview, setCanReview] = useState(false);
  const [canLookup, setCanLookup] = useState(false);
  // View mode ("Ansichtsmodus"): once the trip has begun, editors cannot change anything by accident.
  // Leaving it is remembered for this session only, so the next start is protected again.
  const now = useNow();
  const unlockKey = `reisebuch.unlocked.${tripId}`;
  const [unlocked, setUnlockedState] = useState(() => {
    try {
      return sessionStorage.getItem(unlockKey) === '1';
    } catch {
      return false;
    }
  });
  const [lockNotice, setLockNotice] = useState(false);
  const setUnlocked = (v: boolean) => {
    setUnlockedState(v);
    try {
      if (v) sessionStorage.setItem(unlockKey, '1');
      else sessionStorage.removeItem(unlockKey);
    } catch {
      /* storage can be unavailable */
    }
  };
  const location = useLocation();
  const navigate = useNavigate();
  const consumedNav = useRef(false);

  useEffect(() => {
    api.get<{ enabled: boolean; review?: boolean; placeLookup?: boolean }>('/api/ai/status').then((s) => { setAiEnabled(s.enabled); setCanReview(!!s.review); setCanLookup(!!s.placeLookup); }).catch(() => {});
  }, []);

  /** Reviews documents one after another; leaving the dialog keeps the rest in the inbox. */
  const openReview = useCallback((ids: string[]) => {
    if (!ids.length) return;
    setQueue(ids);
    setQueueTotal(ids.length);
    setDialog({ kind: 'review', attachmentId: ids[0]! });
  }, []);

  const load = useCallback(async () => {
    try {
      const [d, t] = await Promise.all([
        api.get<TripDetail>(`/api/trips/${tripId}`),
        api.get<Timeline>(`/api/trips/${tripId}/timeline`),
      ]);
      setDetail(d);
      setTimeline(t);
      setError(null);
      api.get<{ days: DayWeather[] }>(`/api/trips/${tripId}/weather`).then((r) => setWeather(Object.fromEntries(r.days.map((w) => [w.date, w])))).catch(() => {});
      if (d.items.some((i) => i.type === 'flight' || i.type === 'train')) api.get<{ buffers: Record<string, LiveBuffer> }>(`/api/trips/${tripId}/live-buffers`).then((r) => setBuffers(r.buffers ?? {})).catch(() => {});
      if (d.items.some((i) => i.type === 'flight')) {
        api.get<{ flights: Record<string, FlightLive> }>(`/api/trips/${tripId}/flight-status`).then((r) => setFlightLive(r.flights)).catch(() => {});
      }
      if (d.items.some((i) => i.type === 'train')) {
        api.get<{ trains: Record<string, TrainLive>; connections?: Record<string, TrainTransfer> }>(`/api/trips/${tripId}/train-status`).then((r) => { setTrainLive(r.trains ?? {}); setTransfers(r.connections ?? {}); }).catch(() => {});
      }
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [tripId]);

  // While the trip is open, refresh the live flight status every two minutes (the server asks the airline data on its own schedule).
  useEffect(() => {
    const flights = !!detail?.items.some((i) => i.type === 'flight');
    const trains = !!detail?.items.some((i) => i.type === 'train');
    if (!flights && !trains) return;
    const id = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      api.get<{ buffers: Record<string, LiveBuffer> }>(`/api/trips/${tripId}/live-buffers`).then((r) => setBuffers(r.buffers ?? {})).catch(() => {});
      if (flights) api.get<{ flights: Record<string, FlightLive> }>(`/api/trips/${tripId}/flight-status`).then((r) => setFlightLive(r.flights)).catch(() => {});
      if (trains) api.get<{ trains: Record<string, TrainLive>; connections?: Record<string, TrainTransfer> }>(`/api/trips/${tripId}/train-status`).then((r) => { setTrainLive(r.trains ?? {}); setTransfers(r.connections ?? {}); }).catch(() => {});
    }, 120_000);
    return () => clearInterval(id);
  }, [detail, tripId]);

  /** Acknowledge a hint of the buffer check or take it back. Shared by everyone on the trip. */
  const ackWarning = useCallback(
    async (key: string, ack: boolean) => {
      try {
        if (ack) await api.put(`/api/trips/${tripId}/warnings/${key}/ack`);
        else await api.del(`/api/trips/${tripId}/warnings/${key}/ack`);
        await load();
      } catch (err) {
        setError(errorMessage(err));
      }
    },
    [tripId, load],
  );

  useEffect(() => {
    load();
    const onVisible = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [load]);

  useEffect(() => {
    if (!detail || consumedNav.current) return;
    const state = location.state as { reviewQueue?: string[]; importErrors?: string } | null;
    if (!state) return;
    consumedNav.current = true;
    navigate(location.pathname, { replace: true, state: null });
    if (state.importErrors) setError(`Nicht gelesen:\n${state.importErrors}`);
    if (state.reviewQueue?.length) openReview(state.reviewQueue);
  }, [detail, location, navigate, openReview]);

  if (!detail || !timeline) return error ? <ErrorBox error={error} /> : <Spinner />;

  const isEditor = detail.role !== 'viewer';
  const started = firstStart(timeline) <= now;
  const locked = isEditor && started && !unlocked;
  /** Editing is possible now: an editor, and not in view mode. */
  const canEdit = isEditor && !locked;
  const askUnlock = () => setLockNotice(true);
  const allDates = timeline.phases.flatMap((p) => p.days.map((d) => d.date));
  /** The last day of the trip is over: shown as "abgeschlossen" instead of "läuft". */
  const finished = (allDates.at(-1) ?? '9999') < todayIso();
  const close = () => setDialog(null);
  const saved = () => {
    setDialog(null);
    setQueue([]);
    load();
  };
  const reviewDone = () => {
    const rest = queue.slice(1);
    load();
    if (rest.length) {
      setQueue(rest);
      setDialog({ kind: 'review', attachmentId: rest[0]! });
    } else {
      setQueue([]);
      setDialog(null);
    }
  };
  const clearPhase = async (ids: string[], title: string) => {
    if (!confirm(`Alle ${ids.length} Einträge im Abschnitt „${title}“ löschen?\n\nAngehängte Dokumente werden ebenfalls gelöscht. Mehrtägige Einträge (z. B. Parkplatz) verschwinden auch in anderen Abschnitten.`)) return;
    try {
      await api.post(`/api/trips/${detail.trip.id}/items/delete`, { ids });
      load();
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const aiImport: ReactNode =
    canEdit && aiEnabled ? (
      <AiImportButton tripId={detail.trip.id} label="✨ Mit KI aus Dokumenten aufbauen" onReady={openReview} onError={setError} />
    ) : null;

  return (
    <FlightLiveContext.Provider value={flightLive}>
    <TrainLiveContext.Provider value={trainLive}>
    <BufferContext.Provider value={buffers}>
    <TransferContext.Provider value={transfers}>
    <WeatherContext.Provider value={weather}>
    <div className="page">
      <div className="trip-hero" style={{ ['--trip-color' as string]: detail.trip.color ?? '#14385c' }}>
        <div>
          <h1>{detail.trip.title}</h1>
          <p>{fmtRange(detail.trip.startDate ?? allDates[0] ?? null, detail.trip.endDate ?? allDates.at(-1) ?? null)}</p>
        </div>
        <div className="hero-actions">
          {canReview && (detail.items.length > 0 || detail.cruises.length > 0) && <button className="btn btn-on-color" onClick={() => setDialog({ kind: 'tripreview' })}>🔍 Prüfen</button>}
          {(detail.archived || (allDates.at(-1) ?? '9999') < todayIso()) && (
            <button
              className="btn btn-on-color"
              onClick={async () => {
                try {
                  if (detail.archived) await api.del(`/api/trips/${detail.trip.id}/archive`);
                  else await api.put(`/api/trips/${detail.trip.id}/archive`);
                  await load();
                } catch (err) {
                  setError(errorMessage(err));
                }
              }}
            >
              {detail.archived ? '📤 Aus dem Archiv' : '🗄️ Archivieren'}
            </button>
          )}
          {isEditor && <button className="btn btn-on-color" onClick={() => (locked ? askUnlock() : setDialog({ kind: 'trip' }))}>{locked ? '🔒 Bearbeiten' : 'Bearbeiten'}</button>}
        </div>
      </div>

      <nav className="tabs" role="tablist">
        {(
          [
            ['timeline', 'Ablauf'],
            ...((detail.trip.kind === 'cruise' || detail.cruises.length > 0 ? [['cruise', 'Kreuzfahrt']] : []) as [Tab, string][]),
            ['costs', 'Kosten'],
            ['packing', 'Packliste'],
            ['docs', `Dokumente${detail.attachments.length ? ` (${detail.attachments.length})` : ''}${canEdit && detail.attachments.some((a) => a.analysisStatus === 'done') ? ' 📥' : ''}`],
            ['share', 'Teilen'],
          ] as [Tab, string][]
        ).map(([t, label]) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>
            {label}
          </button>
        ))}
      </nav>
      <ErrorBox error={error} />
      {isEditor && started && (
        <div className={`view-mode${locked ? ' locked' : ''}`} role="status">
          {locked ? (
            <>
              <span>{finished ? <>🏁 <strong>Reise abgeschlossen</strong>: Änderungen sind gesperrt.</> : <>🔒 <strong>Ansichtsmodus</strong>: Die Reise läuft, Änderungen sind gesperrt.</>}</span>
              <button className="link" onClick={askUnlock}>Verlassen</button>
            </>
          ) : (
            <>
              <span>🔓 <strong>Bearbeiten ist aktiv.</strong> Bis du die App schließt.</span>
              <button className="link" onClick={() => setUnlocked(false)}>Ansichtsmodus einschalten</button>
            </>
          )}
        </div>
      )}

      <div className="trip-actions">
        <button className="btn btn-ghost small" onClick={() => setExtra('emergency')}>🆘 Notfall</button>
        <button className="btn btn-ghost small" onClick={() => setExtra('entry')}>🛂 Einreise</button>
        {isEditor && <button className="btn btn-ghost small" onClick={() => setExtra('interview')}>💶 Kosten-Interview</button>}
        <button className="btn btn-ghost small" onClick={() => openReport(detail.trip.id).catch((e) => setError(errorMessage(e)))}>🖨️ Rückblick</button>
        <button className="btn btn-ghost small" onClick={() => setExtra('copy')}>📋 Als Vorlage</button>
      </div>
      {extra === 'interview' && <CostInterview detail={detail} onClose={() => setExtra(null)} onSaved={load} />}
      {extra === 'copy' && <CopyTripDialog detail={detail} onClose={() => setExtra(null)} />}
      {extra === 'emergency' && <EmergencyDialog tripId={detail.trip.id} onClose={() => setExtra(null)} />}
      {extra === 'entry' && <EntryDialog tripId={detail.trip.id} onClose={() => { setExtra(null); load(); }} />}
      {tab === 'timeline' && (
        <ReadinessPanel
          tripId={detail.trip.id}
          version={detail.trip.updatedAt}
          onGo={(target) => {
            if (target === 'interview') setExtra('interview');
            else if (target === 'entry') setExtra('entry');
            else if (target === 'review') setDialog({ kind: 'tripreview' });
            else if (target === 'costs' || target === 'docs' || target === 'packing' || target === 'cruise') setTab(target as Tab);
            else setTab('timeline');
          }}
        />
      )}
      {tab === 'timeline' && (
        <TimelineView
          timeline={timeline}
          detail={detail}
          canEdit={canEdit}
          canAck={isEditor}
          onAck={ackWarning}
          onOpenItem={(item) => setDialog({ kind: 'item', item })}
          onAdd={(date, cruiseDayId, type) => setDialog({ kind: 'item', date, cruiseDayId, type })}
          onAddCruise={() => setDialog({ kind: 'cruise' })}
          onReview={(id) => openReview([id])}
          onClear={clearPhase}
          aiImport={aiImport}
          onOpenDay={(day) => {
            const cruise = detail.cruises.find((c) => c.id === day.cruiseId);
            if (cruise) setDialog({ kind: 'day', cruise, day });
          }}
        />
      )}
      {tab === 'cruise' && (
        <CruiseTab detail={detail} canEdit={canEdit} aiImport={aiImport} onEditCruise={(cruise) => setDialog({ kind: 'cruise', cruise })} onEditDay={(cruise, day) => setDialog({ kind: 'day', cruise, day })} />
      )}
      {tab === 'costs' && <CostsTab detail={detail} canEdit={canEdit} canClaim={isEditor} aiEnabled={aiEnabled} onReview={(id) => openReview([id])} onOpenItem={(item) => setDialog({ kind: 'item', item })} onOpenCruise={(cruise) => (canEdit ? setDialog({ kind: 'cruise', cruise }) : setTab('cruise'))} />}
      {tab === 'docs' && <DocsTab detail={detail} canEdit={canEdit} onChanged={load} onReview={(id) => openReview([id])} onReviewMany={openReview} />}
      {tab === 'packing' && <PackingTab detail={detail} canEdit={canEdit} />}
      {tab === 'share' && <ShareTab detail={detail} onChanged={load} />}

      {isEditor && tab === 'timeline' && (
        <button className="fab" onClick={() => (locked ? askUnlock() : setDialog({ kind: 'item' }))} aria-label={locked ? 'Eintrag hinzufügen (Ansichtsmodus aktiv)' : 'Eintrag hinzufügen'}>{locked ? '🔒' : '+'}</button>
      )}

      {dialog?.kind === 'item' && (
        <ItemForm
          tripId={detail.trip.id}
          cruises={detail.cruises}
          item={dialog.item}
          initialType={dialog.type}
          initialDate={dialog.date}
          initialCruiseDayId={dialog.cruiseDayId}
          tripKind={detail.trip.kind}
          readOnly={!canEdit}
          onUnlock={locked ? () => { setDialog(null); askUnlock(); } : undefined}
          placeLookup={isEditor && canLookup}
          onClose={close}
          onSaved={saved}
        />
      )}
      {dialog?.kind === 'cruise' && <CruiseForm tripId={detail.trip.id} cruise={dialog.cruise} onClose={close} onSaved={saved} />}
      {dialog?.kind === 'day' && <CruiseDayForm cruise={dialog.cruise} day={dialog.day} readOnly={!canEdit} onUnlock={locked ? () => { setDialog(null); askUnlock(); } : undefined} onClose={close} onSaved={saved} />}
      {lockNotice && (
        <Modal
          title="Ansichtsmodus"
          onClose={() => setLockNotice(false)}
          footer={
            <>
              <span className="spacer" />
              <button className="btn" onClick={() => setLockNotice(false)}>Abbrechen</button>
              <button className="btn btn-primary" onClick={() => { setUnlocked(true); setLockNotice(false); }}>Ansichtsmodus verlassen</button>
            </>
          }
        >
          <div className="stack">
            <p>⚠️ <strong>{finished ? 'Die Reise ist abgeschlossen.' : 'Die Reise läuft bereits.'}</strong> Damit nichts aus Versehen verstellt wird, sind Änderungen gesperrt.{finished ? ' Kosten kannst du trotzdem jederzeit mit dem Kosten-Interview nachtragen.' : ''}</p>
            <p className="muted">Verlasse zuerst den Ansichtsmodus, wenn du wirklich etwas ändern möchtest. Er schaltet sich wieder ein, wenn du die App neu öffnest. Ansehen, Anrufen, „Prüfen“ und das Quittieren von Hinweisen gehen weiterhin.</p>
          </div>
        </Modal>
      )}
      {dialog?.kind === 'tripreview' && (
        <TripReviewDialog
          detail={detail}
          canEdit={isEditor}
          onClose={close}
          onOpenItem={(item) => setDialog({ kind: 'item', item })}
          onOpenDay={(cruise, day) => setDialog({ kind: 'day', cruise, day })}
        />
      )}
      {dialog?.kind === 'trip' && <TripSettings detail={detail} onClose={close} onSaved={saved} />}
      {dialog?.kind === 'review' && <DocReview key={dialog.attachmentId} attachmentId={dialog.attachmentId} tripId={detail.trip.id} tripKind={detail.trip.kind} cruises={detail.cruises} position={{ index: queueTotal - queue.length + 1, total: queueTotal }} onClose={saved} onApplied={reviewDone} />}
    </div>
    </WeatherContext.Provider>
    </TransferContext.Provider>
    </BufferContext.Provider>
    </TrainLiveContext.Provider>
    </FlightLiveContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// Timeline
// ---------------------------------------------------------------------------
function TimelineView({
  timeline,
  detail,
  canEdit,
  canAck,
  onAck,
  onOpenItem,
  onAdd,
  onAddCruise,
  onReview,
  onClear,
  aiImport,
  onOpenDay,
}: {
  timeline: Timeline;
  detail: TripDetail;
  canEdit: boolean;
  /** Acknowledging hints is allowed for editors even when the plan itself is locked. */
  canAck: boolean;
  onAck: (key: string, ack: boolean) => Promise<void>;
  onOpenItem: (item: Item) => void;
  onAdd: (date?: string, cruiseDayId?: string, type?: ItemType) => void;
  onAddCruise: () => void;
  onReview: (attachmentId: string) => void;
  onClear: (ids: string[], title: string) => void;
  aiImport: ReactNode;
  onOpenDay: (day: CruiseDay) => void;
}) {
  const now = useNow();
  // Where is "now"? Before the first element that is not over yet, but only while the trip is under way.
  const elements = timeline.phases.flatMap((ph) =>
    ph.days.flatMap((d) => [
      ...(d.cruiseDay ? [{ key: `p:${d.cruiseDay.id}`, end: dayEnd(d.cruiseDay, timeline.defaultTimezone) }] : []),
      ...d.entries.map((e) => ({ key: entryKey(e), end: entryEnd(e) })),
    ]),
  );
  const nowKey = elements.some((e) => e.end < now) ? elements.find((e) => e.end >= now)?.key : undefined;
  const attachmentCount = (itemId: string) => detail.attachments.filter((a) => docItemIds(a).includes(itemId)).length;
  const warningsFor = (itemId: string, role: 'start' | 'end') =>
    timeline.warnings.filter((w) => !w.ack && w.itemId === itemId && (w.role ?? 'start') === role);
  const dayWarnings = (dayId: string) => timeline.warnings.filter((w) => !w.ack && w.cruiseDayId === dayId && !w.itemId);
  const cruisePhases = timeline.phases.filter((p) => p.kind === 'cruise');
  const suggestDate = (phase: TimelinePhase): string | undefined =>
    phase.kind === 'pre'
      ? cruisePhases[0]?.startDate ? addDays(cruisePhases[0].startDate, -1) : undefined
      : phase.kind === 'post'
        ? (cruisePhases.at(-1)?.endDate ?? undefined)
        : undefined;

  const pendingDocs = detail.attachments.filter((a) => a.analysisStatus === 'done');
  const banner =
    canEdit && pendingDocs.length > 0 ? (
      <button className="inbox-banner" onClick={() => onReview(pendingDocs[0]!.id)}>
        <span aria-hidden>📥</span>
        <span>
          <strong>{pendingDocs.length === 1 ? '1 Dokument wartet' : `${pendingDocs.length} Dokumente warten`} auf Zuordnung</strong>
          <br />
          <small>Die KI hat Vorschläge erstellt. Tippe zum Prüfen.</small>
        </span>
      </button>
    ) : null;

  if (timeline.phases.length === 0) {
    return (
      <>
      {banner}
      <Empty icon={tripKindInfo(detail.trip.kind).icon} title="Noch nichts geplant">
        <p>
          {detail.trip.kind === 'cruise'
            ? 'Füge Flüge, Hotels und Transfers hinzu – oder lege direkt die Kreuzfahrt mit ihrer Route an.'
            : detail.trip.kind === 'roundtrip'
              ? 'Lege die Stationen deiner Rundreise an und ergänze Verbindungen, Unterkünfte und Aktivitäten.'
              : 'Füge Flüge, Unterkünfte, Mietwagen und Aktivitäten hinzu.'}
        </p>
        {canEdit && (
          <div className="btn-row">
            {aiImport}
            {detail.trip.kind === 'cruise' && <button className="btn btn-primary" onClick={onAddCruise}>🛳️ Kreuzfahrt anlegen</button>}
            {detail.trip.kind === 'roundtrip' && <button className="btn btn-primary" onClick={() => onAdd(undefined, undefined, 'stop')}>📍 Station anlegen</button>}
            <button className="btn" onClick={() => onAdd()}>+ Eintrag</button>
          </div>
        )}
      </Empty>
      </>
    );
  }

  return (
    <div className="timeline">
      {banner}
      {timeline.warnings.length > 0 && <WarningList timeline={timeline} detail={detail} canAck={canAck} onAck={onAck} onOpenItem={onOpenItem} />}
      {detail.trip.kind === 'cruise' && detail.cruises.length === 0 && canEdit && (
        <button className="hint-card" onClick={onAddCruise}>
          🛳️ <span><strong>Kreuzfahrt hinzufügen</strong><br /><small>Dann wird dein Ablauf automatisch in Anreise, Kreuzfahrt und Abreise gegliedert.</small></span>
        </button>
      )}
      {timeline.phases.map((phase, i) => (
        <PhaseSection
          key={`${phase.kind}-${i}`}
          phase={phase}
          cabin={detail.cruises.find((c) => c.id === phase.cruiseId)?.cabin}
          now={now}
          nowKey={nowKey}
          tripKind={detail.trip.kind}
          suggestDate={suggestDate(phase)}
          timeline={timeline}
          canEdit={canEdit}
          attachmentCount={attachmentCount}
          warningsFor={warningsFor}
          dayWarnings={dayWarnings}
          onOpenItem={onOpenItem}
          onAdd={onAdd}
          onClear={onClear}
          onOpenDay={onOpenDay}
        />
      ))}
    </div>
  );
}

function WarningList({ timeline, detail, canAck, onAck, onOpenItem }: { timeline: Timeline; detail: TripDetail; canAck: boolean; onAck: (key: string, ack: boolean) => Promise<void>; onOpenItem: (i: Item) => void }) {
  const pace = timeline.pace;
  const [open, setOpen] = useState(true);
  const [showAcked, setShowAcked] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const live = timeline.warnings.filter((w) => !w.ack);
  const acked = timeline.warnings.filter((w) => w.ack);
  const errors = live.filter((w) => w.level === 'error').length;
  const warns = live.filter((w) => w.level === 'warning').length;
  const infos = live.length - errors - warns;
  const summary = [errors && `${errors} kritisch`, warns && `${warns} knapp`, infos && `${infos} Hinweis${infos > 1 ? 'e' : ''}`].filter(Boolean).join(' · ');
  const act = async (key: string, ack: boolean) => {
    setBusyKey(key);
    await onAck(key, ack);
    setBusyKey(null);
  };
  const row = (w: TimelineWarning, quittiert: boolean) => {
    const item = w.itemId ? detail.items.find((x) => x.id === w.itemId) : undefined;
    return (
      <li key={w.key} className={`check-item check-${w.level}${quittiert ? ' acked' : ''}`}>
        <span>
          {w.personal && <b className="chip-personal">nur persönlich</b>}
          {w.message}
          {quittiert && w.ack && <small className="muted ack-by"> ✓ quittiert{w.ack.by ? ` von ${w.ack.by}` : ''}, {new Date(w.ack.at).toLocaleString('de-CH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</small>}
        </span>
        <span className="check-actions">
          {item && <button className="link" onClick={() => onOpenItem(item)}>öffnen</button>}
          {canAck && <button className="link" disabled={busyKey === w.key} onClick={() => act(w.key, !quittiert)}>{quittiert ? 'zurücknehmen' : 'quittieren'}</button>}
        </span>
      </li>
    );
  };
  return (
    <section className={`checks ${errors ? 'has-error' : warns ? 'has-warning' : live.length === 0 ? 'all-acked' : ''}`}>
      <button className="checks-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span>{live.length === 0 ? `✓ Puffer-Check: ${acked.length === 1 ? 'der Hinweis ist' : `alle ${acked.length} Hinweise sind`} quittiert` : `${errors ? '⛔' : warns ? '⚠️' : 'ℹ️'} Puffer-Check: ${summary}`}</span>
        <span aria-hidden>{open ? '▾' : '▸'}</span>
      </button>
      {open && pace && (
        <p className="muted small-print checks-note">Mit deinem persönlichen Zeitbedarf (× {String(pace.factor).replace('.', ',')}{pace.extraMinutes ? ` + ${pace.extraMinutes} min` : ''}). Die Einstellung findest du unter Einstellungen.</p>
      )}
      {open && live.length > 0 && <ul>{live.map((w) => row(w, false))}</ul>}
      {open && acked.length > 0 && (
        <>
          <button className="link acked-toggle" onClick={() => setShowAcked(!showAcked)} aria-expanded={showAcked}>
            {showAcked ? '▾' : '▸'} Quittiert ({acked.length})
          </button>
          {showAcked && <ul className="acked-list">{acked.map((w) => row(w, true))}</ul>}
        </>
      )}
    </section>
  );
}

const QUICK_ADD: ItemType[] = ['flight', 'train', 'transfer', 'hotel', 'parking', 'car_rental'];
const TRIP_QUICK_ADD: Record<TripKind, ItemType[]> = {
  cruise: QUICK_ADD,
  city: ['flight', 'hotel', 'car_rental', 'transfer', 'activity', 'restaurant'],
  roundtrip: ['stop', 'hotel', 'train', 'car_rental', 'flight', 'activity'],
};
const PHASE_ICONS: Record<TimelinePhase['kind'], string> = { trip: '🗺️', pre: '🛫', cruise: '🛳️', between: '🏨', post: '🛬' };

/** When an entry begins; entries without a time begin at the start of their day. */
function entryStart(e: TimelineEntry): number {
  const local = e.role === 'end' ? (e.item.endLocal ?? e.item.startLocal) : e.item.startLocal;
  return localToInstant(local.length > 10 ? local : `${local}T00:00`, e.timezone);
}

/** The moment the first point of the trip begins (Infinity for an empty trip). */
function firstStart(timeline: Timeline): number {
  let first = Infinity;
  for (const ph of timeline.phases) {
    for (const d of ph.days) {
      if (d.cruiseDay) first = Math.min(first, localToInstant(`${d.date}T${d.cruiseDay.arrival ?? '00:00'}`, d.cruiseDay.timezone ?? timeline.defaultTimezone));
      for (const e of d.entries) first = Math.min(first, entryStart(e));
    }
  }
  return first;
}

const SPAN_ITEMS = ['hotel', 'car_rental', 'parking', 'stop'];
const entryKey = (e: TimelineEntry) => `${e.itemId}-${e.role}`;

/** The moment an entry is over: its end for flights and the like, its own time for check-in/check-out entries. */
function entryEnd(e: TimelineEntry): number {
  const { item } = e;
  if (e.role === 'end') return localToInstant(item.endLocal ?? item.startLocal, e.timezone);
  if (!SPAN_ITEMS.includes(item.type) && item.endLocal) return localToInstant(item.endLocal, item.endTz ?? e.timezone);
  return localToInstant(item.startLocal, e.timezone);
}
const dayEnd = (day: CruiseDay, defaultTz: string): number => localToInstant(day.departure && day.kind !== 'sea' ? `${day.date}T${day.departure}` : day.date, day.timezone ?? defaultTz);

/** Marker on the time line: where "now" is. */
function NowMarker({ now, tz }: { now: number; tz: string }) {
  const time = new Date(now).toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit', timeZone: tz });
  return (
    <div className="now-marker" role="separator" aria-label={`Jetzt, ${time}`}>
      <span className="now-pill">Jetzt · {time}</span>
    </div>
  );
}

function PhaseSection({
  phase,
  cabin,
  now,
  nowKey,
  tripKind,
  suggestDate,
  timeline,
  canEdit,
  attachmentCount,
  warningsFor,
  dayWarnings,
  onOpenItem,
  onAdd,
  onClear,
  onOpenDay,
}: {
  phase: TimelinePhase;
  /** Cabin of the cruise this phase shows, so it is at hand without searching. */
  cabin?: string | null;
  /** Current time (ms) and the element before which the "now" marker goes. */
  now: number;
  nowKey?: string;
  tripKind: TripKind;
  suggestDate?: string;
  timeline: Timeline;
  canEdit: boolean;
  attachmentCount: (id: string) => number;
  warningsFor: (id: string, role: 'start' | 'end') => Timeline['warnings'];
  dayWarnings: (id: string) => Timeline['warnings'];
  onOpenItem: (item: Item) => void;
  onAdd: (date?: string, cruiseDayId?: string, type?: ItemType) => void;
  onClear: (ids: string[], title: string) => void;
  onOpenDay: (day: CruiseDay) => void;
}) {
  const itemIds = [...new Set(phase.days.flatMap((d) => d.entries.map((e) => e.itemId)))];
  return (
    <section className={`phase phase-${phase.kind}`}>
      <header className="phase-head">
        <span className="phase-icon" aria-hidden>{PHASE_ICONS[phase.kind]}</span>
        <div>
          <h2>{phase.title}</h2>
          <p>{fmtRange(phase.startDate, phase.endDate)}{phase.kind === 'cruise' ? ` · ${phase.days.length} Tage` : ''}</p>
          {phase.kind === 'cruise' && cabin && <p className="phase-cabin">🛏️ Kabine <strong>{cabin}</strong></p>}
        </div>
        {canEdit && phase.kind !== 'cruise' && itemIds.length > 0 && (
          <button className="btn btn-ghost small clear-btn" onClick={() => onClear(itemIds, phase.title)} aria-label={`Abschnitt ${phase.title} leeren`}>Leeren</button>
        )}
      </header>
      {canEdit && (phase.kind === 'pre' || phase.kind === 'post' || (phase.kind === 'trip' && tripKind !== 'cruise')) && (
        <div className="quick-add" aria-label={`${phase.title} planen`}>
          {(phase.kind === 'trip' ? TRIP_QUICK_ADD[tripKind] : QUICK_ADD).map((t) => (
            <button key={t} type="button" className="type-chip" onClick={() => onAdd(suggestDate, undefined, t)}>
              <span aria-hidden>{itemTypeInfo(t).icon}</span> {itemTypeInfo(t).label}
            </button>
          ))}
        </div>
      )}
      {phase.days.length === 0 && (
        <p className="muted phase-empty">
          {phase.kind === 'pre'
            ? 'Noch nichts geplant. Wie kommst du zum Schiff? Flug, Bahn, eigenes Auto mit Parkplatz, Übernachtung vor der Abfahrt, Transfer zum Hafen …'
            : 'Noch nichts geplant. Wie geht es nach der Ausschiffung weiter? Transfer, Übernachtung, Rückflug, Parkplatz abholen …'}
        </p>
      )}
      {phase.days.map((day) => {
        const cd = day.cruiseDay;
        const tz = timeline.defaultTimezone;
        const today = todayIn(tz, now);
        const keys = [...(cd ? [`p:${cd.id}`] : []), ...day.entries.map(entryKey)];
        const dayFuture = day.date > today;
        const marker = (k: string, inside: boolean) => (nowKey === k && (inside ? !(dayFuture && k === keys[0]) : dayFuture && k === keys[0]) ? <NowMarker now={now} tz={tz} /> : null);
        const cdPast = !!cd && dayEnd(cd, tz) < now;
        const allPast = keys.length > 0 ? (!cd || cdPast) && day.entries.every((e) => entryEnd(e) < now) : day.date < today;
        return (
          <div className={`day${allPast ? ' day-past' : ''}`} key={`${day.date}-${cd?.id ?? ''}`}>
            {keys[0] && marker(keys[0], false)}
            <div className="day-head">
              <span className="day-date">{fmtDayHeader(day.date)}</span>
              <DayWeatherLabel date={day.date} />
              {canEdit && (
                <button className="icon-btn small" onClick={() => onAdd(day.date, cd && cd.kind !== 'sea' ? cd.id : undefined, cd?.kind === 'port' ? 'excursion' : undefined)} aria-label="Eintrag an diesem Tag hinzufügen">+</button>
              )}
            </div>
            {cd && marker(`p:${cd.id}`, true)}
            {cd && <PortCard day={cd} past={cdPast} defaultTz={timeline.defaultTimezone} warnings={dayWarnings(cd.id)} onClick={() => onOpenDay(cd)} />}
            {day.entries.map((e) => (
              <Fragment key={entryKey(e)}>
                {marker(entryKey(e), true)}
                <EntryRow entry={e} past={entryEnd(e) < now} defaultTz={timeline.defaultTimezone} attachments={e.role === 'start' ? attachmentCount(e.itemId) : 0} warnings={warningsFor(e.itemId, e.role)} onClick={() => onOpenItem(e.item)} />
              </Fragment>
            ))}
          </div>
        );
      })}
    </section>
  );
}

/** Local "HH:MM" plus the ship's offset in minutes. */
function shipClock(hhmm: string, offset: number): string {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  const t = (((h * 60 + m + offset) % 1440) + 1440) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}

function PortCard({ day, past, defaultTz, warnings, onClick }: { day: CruiseDay; past?: boolean; defaultTz: string; warnings: Timeline['warnings']; onClick: () => void }) {
  const info = dayKindInfo(day.kind);
  const tz = day.timezone && tzLabel(day.timezone, day.date) !== tzLabel(defaultTz, day.date) ? tzLabel(day.timezone, day.date) : null;
  const times: [string, string | null][] =
    day.kind === 'embarkation'
      ? [['Check-in', day.arrival], ['Alle an Bord', day.allAboard], ['Abfahrt', day.departure]]
      : day.kind === 'disembarkation'
        ? [['Ankunft', day.arrival], ['Von Bord bis', day.departure]]
        : [['An', day.arrival], ['Ab', day.departure], ['Alle an Bord', day.allAboard]];
  return (
    <button className={`port-card kind-${day.kind}${past ? ' is-past' : ''}`} onClick={onClick}>
      <span className="port-icon" aria-hidden>{info.icon}</span>
      <span className="port-main">
        <strong>{day.kind === 'sea' ? 'Seetag' : (day.portName ?? info.label)}</strong>
        {day.kind !== 'sea' && (
          <small>
            {info.label}
            {day.country ? ` · ${day.country}` : ''}
            {day.tender ? ' · Tender' : ''}
            {tz ? ` · Ortszeit ${tz}` : ''}
          </small>
        )}
        {day.shipOffset && day.allAboard ? <small className="ship-time">Bordzeit {shipClock(day.allAboard, day.shipOffset)} = Alle an Bord {day.allAboard} Ortszeit</small> : null}
        {day.notes && <small className="muted">{day.notes}</small>}
        {(day.infos?.length ?? 0) > 0 && <small className="muted">{day.infos.some((i) => i.kind === 'emergency') ? '🆘' : '☎️'} {day.infos.length} Zusatzinfo{day.infos.length > 1 ? 's' : ''}</small>}
        {warnings.map((w, i) => <small key={i} className={`inline-warn ${w.level}`}>{w.personal ? 'Für dich knapp: ' : ''}{w.message}</small>)}
      </span>
      {day.kind !== 'sea' && (
        <span className="port-times">
          {times.filter(([, v]) => v).map(([label, v]) => (
            <span key={label} className={label === 'Alle an Bord' ? 'all-aboard' : ''}>
              <small>{label}</small> {v}
            </span>
          ))}
        </span>
      )}
    </button>
  );
}

function DayWeatherLabel({ date }: { date: string }) {
  const w = useContext(WeatherContext)[date];
  if (!w) return null;
  return (
    <span className="day-weather" title={`${w.text}${w.wind !== null ? `, Wind bis ${w.wind} km/h` : ''} (Open-Meteo)`}>
      {w.icon} {w.tMax ?? '?'}°/{w.tMin ?? '?'}°{w.rain !== null && w.rain >= 30 ? ` · ☔ ${w.rain} %` : ''} · {w.place}
    </span>
  );
}

/** "Live: +45 min, Abflug 10:25 · Stand 07:42" */
function liveLine(l: FlightLive): string {
  const at = new Date(l.checkedAt).toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' });
  const state = l.cancelled
    ? 'annulliert'
    : l.diverted
      ? 'umgeleitet'
      : l.delayMinutes !== null && l.delayMinutes >= 5
        ? `+${l.delayMinutes} min, Abflug ${l.depRevised?.slice(11, 16) ?? '?'}`
        : /landed|arrived/i.test(l.status)
          ? `gelandet${l.arrRevised ? ` ${l.arrRevised.slice(11, 16)}` : ''}`
          : /departed|enroute/i.test(l.status)
            ? 'gestartet'
            : 'planmäßig';
  return `Live: ${state} · Stand ${at} (AeroDataBox)`;
}

/** "Live: +12 min, Abfahrt 14:44, Gleis 9 (statt 7) · Stand 14:20 (Deutsche Bahn)" */
function trainLine(l: TrainLive): string {
  const at = new Date(l.checkedAt).toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' });
  const state = l.cancelled
    ? 'fällt aus'
    : l.delayMinutes !== null && l.delayMinutes >= 3
      ? `+${l.delayMinutes} min, Abfahrt ${l.depRevised?.slice(11, 16) ?? '?'}`
      : 'pünktlich';
  const platform = l.platform ? `, Gleis ${l.platform}${l.platformPlanned && l.platformPlanned !== l.platform ? ` (statt ${l.platformPlanned})` : ''}` : '';
  const reason = l.messages?.length ? `, ${l.messages[0]}` : '';
  return `Live: ${state}${l.cancelled ? '' : platform}${reason} · Stand ${at} (${l.provider === 'db' ? 'Deutsche Bahn' : 'SBB'})`;
}

/** "Umstieg Bochum Hbf: noch 1 min (geplant 7, nötig 5) · Ankunft 16:23 (+6)" (server 1.9.0) */
function transferLine(t: TrainTransfer): string {
  const state = t.level === 'missed' ? `nicht erreichbar (Ankunft ${t.arrRevised?.slice(11, 16) ?? '?'}, Abfahrt ${t.depRevised?.slice(11, 16) ?? '?'})` : `noch ${t.minutes} min`;
  const need = t.needMinutes !== t.needNormalMinutes ? `${t.needNormalMinutes} min normal, ${t.needMinutes} min persönlich` : `${t.needMinutes} min`;
  const arr = t.level !== 'missed' && t.arrDelay ? ` · Ankunft ${t.arrRevised?.slice(11, 16)} (+${t.arrDelay})` : '';
  const next = t.alternatives?.length ? `. Nächster: ${t.alternatives.map((a) => `${a.train} um ${a.time.slice(11, 16)}${a.platform ? `, Gl. ${a.platform}` : ''}`).join('; danach ')}` : '';
  if (t.nextCancelled) return `Umstieg ${t.station}: Anschlusszug fällt aus${next}`;
  return `Umstieg ${t.station}: ${state} (geplant ${t.plannedMinutes} min, nötig ${need})${arr}${t.estimated ? ', geschätzt' : ''}${next}`;
}

const span = (min: number) => { const h = Math.floor(Math.abs(min) / 60); const m = Math.abs(min) % 60; return h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`; };

/** "Puffer bis Abflug LX 1726 (16:00): 1 h 30 min (nötig 2 h) · Ankunft 14:30 (+80)" */
function bufferLine(b: LiveBuffer): string {
  const state = b.level === 'missed' ? 'nicht erreichbar' : span(b.minutes);
  const need = b.needMinutes !== b.needNormalMinutes ? `${span(b.needNormalMinutes)} normal, ${span(b.needMinutes)} persönlich` : span(b.needMinutes);
  const arr = b.arrDelay ? ` · Ankunft ${b.arrRevised.slice(11, 16)} (${b.arrDelay > 0 ? '+' : ''}${b.arrDelay})` : '';
  return `Puffer bis ${b.label} ${b.name} (${b.target.slice(11, 16)}): ${state} (nötig ${need})${arr}${b.estimated ? ', geschätzt' : ''}`;
}

function EntryRow({ entry, past, defaultTz, attachments, warnings, onClick }: { entry: TimelineEntry; past?: boolean; defaultTz: string; attachments: number; warnings: Timeline['warnings']; onClick: () => void }) {
  const liveAll = useContext(FlightLiveContext);
  const { item } = entry;
  const liveData = item.type === 'flight' && !past ? liveAll[item.id] : undefined;
  const live = liveData?.checkedAt ? liveData : undefined;
  const trainAll = useContext(TrainLiveContext);
  const trainData = item.type === 'train' && !past ? trainAll[item.id] : undefined;
  const train = trainData?.checkedAt ? trainData : undefined;
  const transferAll = useContext(TransferContext);
  const transfer = item.type === 'train' && !past ? transferAll[item.id] : undefined;
  const buffer = useContext(BufferContext)[item.id];
  const info = itemTypeInfo(item.type);
  const isEnd = entry.role === 'end';
  const endTime = !isEnd && item.endLocal && item.endLocal.slice(0, 10) === item.startLocal.slice(0, 10) && item.endLocal.length > 10 ? item.endLocal.slice(11, 16) : null;
  const arrivesOtherDay = !isEnd && item.endLocal && item.endLocal.slice(0, 10) !== item.startLocal.slice(0, 10) && !['hotel', 'car_rental', 'parking'].includes(item.type);
  const tz = tzLabel(entry.timezone, item.startLocal) !== tzLabel(defaultTz, item.startLocal) ? tzLabel(entry.timezone, item.startLocal) : null;
  const level = warnings.find((w) => w.level === 'error') ? 'error' : warnings.find((w) => w.level === 'warning') ? 'warning' : null;
  return (
    <button className={`entry type-${item.type}${isEnd ? ' is-end' : ''}${level ? ` has-${level}` : ''}${past ? ' is-past' : ''}`} onClick={onClick}>
      <span className="entry-time">
        {entry.time ?? '—'}
        {endTime && <small>– {endTime}</small>}
        {tz && entry.time && <small className="tz">{tz}</small>}
      </span>
      <span className="entry-icon" aria-hidden>{info.icon}</span>
      <span className="entry-main">
        <strong>{isEnd ? `${endLabel[item.type] ?? 'Ende'}: ${item.title}` : item.title}</strong>
        {!isEnd && <small>{itemSubtitle(item)}</small>}
        {!isEnd && placeLine(item) && <small className="entry-where">{placeLine(item)}</small>}
        {!isEnd && live && <small className={`entry-live${live.cancelled || (live.delayMinutes ?? 0) >= 15 ? ' late' : ''}`}>{liveLine(live)}</small>}
        {!isEnd && train && <small className={`entry-live${train.cancelled || (train.delayMinutes ?? 0) >= 5 ? ' late' : ''}`}>{trainLine(train)}</small>}
        {!isEnd && transfer && <small className={`entry-live${transfer.level !== 'ok' || transfer.nextCancelled ? ' late' : ''}`}>{transfer.level === 'ok' && !transfer.nextCancelled ? '' : '⚠️ '}{transferLine(transfer)}</small>}
        {!isEnd && !past && buffer && <small className={`entry-live${buffer.level !== 'ok' ? ' late' : ''}`}>{buffer.level === 'ok' ? '' : '⚠️ '}{bufferLine(buffer)}</small>}
        {arrivesOtherDay && <small>Ankunft {fmtDate(item.endLocal, { weekday: 'short', day: 'numeric', month: 'short' })} {item.endLocal!.slice(11, 16)}</small>}
        {warnings.filter((w) => w.level !== 'info').map((w, i) => <small key={i} className={`inline-warn ${w.level}`}>{w.personal ? 'Für dich knapp: ' : ''}{w.message}</small>)}
      </span>
      <span className="entry-meta">
        {item.confirmation && !isEnd && <small className="code">{item.confirmation}</small>}
        {!isEnd && (item.infos?.length ?? 0) > 0 && <small title="Zusatzinfos">{item.infos.some((i) => i.kind === 'emergency') ? '🆘' : '☎️'} {item.infos.length}</small>}
        {attachments > 0 && <small>📎 {attachments}</small>}
      </span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Cruise tab
// ---------------------------------------------------------------------------
function CruiseTab({ detail, canEdit, aiImport, onEditCruise, onEditDay }: { detail: TripDetail; canEdit: boolean; aiImport: ReactNode; onEditCruise: (c?: Cruise) => void; onEditDay: (c: Cruise, d?: CruiseDay) => void }) {
  if (detail.cruises.length === 0) {
    return (
      <Empty icon="🛳️" title="Keine Kreuzfahrt">
        <p>Lege Schiff, Kabine und Route an. Hafentage mit „Alle an Bord“-Zeiten werden dann im Ablauf angezeigt und geprüft.</p>
        {canEdit && (
          <div className="btn-row">
            {aiImport}
            <button className="btn btn-primary" onClick={() => onEditCruise()}>Kreuzfahrt von Hand anlegen</button>
          </div>
        )}
      </Empty>
    );
  }
  const excursionCount = (dayId: string) => detail.items.filter((i) => i.cruiseDayId === dayId).length;
  return (
    <div className="stack">
      {detail.cruises.map((c) => (
        <section key={c.id} className="card">
          <header className="card-head">
            <div>
              <h2>🛳️ {c.shipName}</h2>
              {c.cabin && <p className="phase-cabin">🛏️ Kabine <strong>{c.cabin}</strong></p>}
              <p className="muted">{[c.cruiseLine, c.bookingRef && `Buchung ${c.bookingRef}`].filter(Boolean).join(' · ')}</p>
            </div>
            {canEdit && <button className="btn" onClick={() => onEditCruise(c)}>Bearbeiten</button>}
          </header>
          {c.notes && <p className="notes">{c.notes}</p>}
          <table className="route">
            <thead>
              <tr><th>Datum</th><th>Hafen</th><th>An</th><th>Ab</th><th>An Bord</th></tr>
            </thead>
            <tbody>
              {c.days.map((d) => (
                <tr key={d.id} onClick={() => canEdit && onEditDay(c, d)} className={canEdit ? 'clickable' : ''}>
                  <td>{fmtDate(d.date, { weekday: 'short', day: 'numeric', month: 'short' })}</td>
                  <td>
                    <span aria-hidden>{dayKindInfo(d.kind).icon}</span> {d.kind === 'sea' ? <em>Seetag</em> : (d.portName ?? dayKindInfo(d.kind).label)}
                    {d.tender && <span className="badge small">Tender</span>}
                    {excursionCount(d.id) > 0 && <span className="badge small" title="Einträge an diesem Tag">📌 {excursionCount(d.id)}</span>}
                  </td>
                  <td>{d.arrival ?? ''}</td>
                  <td>{d.departure ?? ''}</td>
                  <td className="all-aboard">{d.allAboard ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {canEdit && <button className="btn btn-ghost" onClick={() => onEditDay(c)}>+ Reisetag</button>}
        </section>
      ))}
      {canEdit && <button className="btn" onClick={() => onEditCruise()}>+ Weitere Kreuzfahrt (Back-to-Back)</button>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Documents tab
// ---------------------------------------------------------------------------
/**
 * Search in the content of the documents (1.6.0): words always; with Ollama in the home network also by meaning.
 * Results open the document.
 */
function DocSearch({ tripId, onOpen }: { tripId: string; onOpen: (id: string, name: string) => void }) {
  const [q, setQ] = useState('');
  const [result, setResult] = useState<DocSearchResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (e?: FormEvent) => {
    e?.preventDefault();
    if (q.trim().length < 2) return;
    setBusy(true);
    setError(null);
    try {
      setResult(await api.get<DocSearchResponse>(`/api/trips/${tripId}/doc-search?q=${encodeURIComponent(q.trim())}`));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card doc-search">
      <form className="doc-search-form" onSubmit={run}>
        <input type="search" value={q} onChange={(e) => { setQ(e.target.value); if (!e.target.value) setResult(null); }} placeholder="In Dokumenten suchen, z. B. Frühstück, Buchungsnummer" aria-label="In Dokumenten suchen" />
        <button className="btn" disabled={busy || q.trim().length < 2}>{busy ? '…' : 'Suchen'}</button>
      </form>
      {error && <ErrorBox error={error} />}
      {result && (
        <>
          {result.results.length === 0 ? (
            <p className="muted small-print">Nichts gefunden.</p>
          ) : (
            <ul className="plain-list doc-hits">
              {result.results.map((h) => (
                <li key={h.attachmentId}>
                  <button className="link-like" onClick={() => onOpen(h.attachmentId, h.filename)}>📄 {h.filename}</button>
                  {h.how !== 'words' && <span className="badge small">{h.how === 'both' ? 'Wort und Sinn' : 'ähnlicher Sinn'}</span>}
                  <p className="muted small-print">{h.snippet}</p>
                </li>
              ))}
            </ul>
          )}
          <p className="muted small-print">
            {result.indexed < result.documents ? `${result.indexed} von ${result.documents} Dokumenten durchsuchbar, der Rest folgt in wenigen Minuten. ` : ''}
            {result.meaning ? 'Suche nach Wörtern und Sinn (Ollama).' : 'Suche nach Wörtern.'}
          </p>
        </>
      )}
    </section>
  );
}

function DocsTab({ detail, canEdit, onChanged, onReview, onReviewMany }: { detail: TripDetail; canEdit: boolean; onChanged: () => void; onReview: (attachmentId: string) => void; onReviewMany: (ids: string[]) => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [itemId, setItemId] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [linking, setLinking] = useState<string | null>(null);
  const [ai, setAi] = useState<{ enabled: boolean; model: string | null } | null>(null);
  useEffect(() => {
    api.get<{ enabled: boolean; model: string | null }>('/api/ai/status').then(setAi).catch(() => setAi({ enabled: false, model: null }));
  }, []);

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    setError(null);
    try {
      for (const [n, file] of Array.from(files).entries()) {
        setProgress(`${n + 1} von ${files.length}: ${file.name}`);
        const fd = new FormData();
        fd.append('file', file);
        await api.post(`/api/trips/${detail.trip.id}/attachments${itemId ? `?itemId=${itemId}` : ''}`, fd);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
      setProgress(null);
      onChanged();
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const open = (id: string, name: string) => api.openAttachment(id, name).catch((e) => setError(errorMessage(e)));
  const inbox = detail.attachments.filter((a) => a.analysisStatus === 'done' || a.analysisStatus === 'failed');
  const act = async (id: string, path: 'analyze' | 'dismiss') => {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/api/attachments/${id}/${path}`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
      onChanged();
    }
  };
  const remove = async (id: string, name: string) => {
    if (!confirm(`„${name}“ löschen?`)) return;
    try {
      await api.del(`/api/attachments/${id}`);
      onChanged();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  // A document with several entries (1.5.0) is listed under each of them.
  const groups = new Map<string, typeof detail.attachments>();
  for (const a of detail.attachments) {
    const keys = docItemIds(a);
    for (const key of keys.length ? keys : ['']) groups.set(key, [...(groups.get(key) ?? []), a]);
  }
  const autoApplied = detail.attachments.filter((a) => a.autoApplied);
  const undo = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ removed: number; kept: number }>(`/api/attachments/${id}/undo-auto`);
      if (r.kept) setError(`${r.kept} ${r.kept === 1 ? 'Eintrag wurde' : 'Einträge wurden'} inzwischen geändert und bleiben stehen.`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
      onChanged();
    }
  };
  const titleOf = (id: string) => (id ? (detail.items.find((i) => i.id === id)?.title ?? 'Eintrag') : 'Allgemein');

  return (
    <div className="stack">
      {detail.attachments.length > 0 && <DocSearch tripId={detail.trip.id} onOpen={open} />}
      {canEdit && (
        <section className="card upload">
          <Field label="Zuordnen zu">
            <select value={itemId} onChange={(e) => setItemId(e.target.value)}>
              <option value="">Allgemein (ganze Reise)</option>
              {detail.items.map((i) => (
                <option key={i.id} value={i.id}>{itemTypeInfo(i.type).icon} {i.title} · {fmtDate(i.startLocal, { day: 'numeric', month: 'short' })}</option>
              ))}
            </select>
          </Field>
          <input ref={fileRef} type="file" multiple hidden onChange={(e) => upload(e.target.files)} accept="application/pdf,image/*,.pkpass,.eml,.txt,.html" />
          {ai?.enabled && <AiImportButton tripId={detail.trip.id} label="✨ Mit KI zuordnen" onReady={onReviewMany} onError={setError} />}
          <button className={`btn${ai?.enabled ? '' : ' btn-primary'}`} onClick={() => fileRef.current?.click()} disabled={busy}>
            {busy ? 'Lädt hoch…' : ai?.enabled ? '📎 Nur ablegen (ohne KI)' : '📎 Dateien hochladen'}
          </button>
          {progress && <p className="muted wide-line">Datei {progress}.</p>}
          {ai?.enabled && !progress && (
            <p className="privacy-note wide-line">
              <strong>Mit KI zuordnen</strong> liest Bestätigungen, Tickets, Screenshots und Text und legt die Einträge nach deiner Bestätigung an. Der Inhalt geht dabei an den eingestellten KI-Anbieter. <strong>Nur ablegen</strong> speichert die Dateien, ohne sie zu lesen.
            </p>
          )}
          {ai && !ai.enabled && <p className="privacy-note wide-line">Die automatische Zuordnung ist nicht eingerichtet (kein KI-Schlüssel, Einstellungen → KI und Dokumente).</p>}
        </section>
      )}
      {autoApplied.length > 0 && (
        <section className="card inbox">
          <h3>✅ Automatisch übernommen</h3>
          <ul>
            {autoApplied.map((a) => (
              <li key={a.id}>
                <span className="file-name">{a.filename}</span>
                <small className="muted">{a.autoApplied!.itemCount} {a.autoApplied!.itemCount === 1 ? 'Eintrag' : 'Einträge'}</small>
                {canEdit && <button className="btn small" disabled={busy} onClick={() => undo(a.id)}>Rückgängig</button>}
              </li>
            ))}
          </ul>
          <p className="muted small-print">Rückgängig löscht die neuen Einträge wieder und legt die Vorschläge zum Prüfen hin. Das Dokument bleibt.</p>
        </section>
      )}
      {canEdit && inbox.length > 0 && (
        <section className="card inbox">
          <h3>📥 Zu prüfen</h3>
          <ul>
            {inbox.map((a) => (
              <li key={a.id}>
                <span className="file-name">{a.filename}</span>
                {a.analysisStatus === 'done' ? (
                  <button className="btn btn-primary small" onClick={() => onReview(a.id)}>Prüfen</button>
                ) : (
                  <>
                    <small className="error-text">{a.analysisError ?? 'Analyse fehlgeschlagen'}</small>
                    {ai?.enabled && <button className="btn small" disabled={busy} onClick={() => act(a.id, 'analyze')}>Erneut versuchen</button>}
                    <button className="btn btn-ghost small" disabled={busy} onClick={() => act(a.id, 'dismiss')}>Nur behalten</button>
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <ErrorBox error={error} />
      {detail.attachments.length === 0 && <Empty icon="📄" title="Keine Dokumente"><p>Bordkarten, Tickets, Hotelbestätigungen, Ausflugs-Vouchers – alles an einem Ort.</p></Empty>}
      {[...groups.entries()].map(([key, files]) => (
        <section key={key} className="card">
          <h3>{titleOf(key)}</h3>
          <ul className="file-list">
            {files.map((a) => (
              <li key={a.id}>
                <button className="file" onClick={() => open(a.id, a.filename)}>
                  <span aria-hidden>{a.mime.startsWith('image/') ? '🖼️' : a.mime === 'application/pdf' ? '📕' : '📄'}</span>
                  <span className="file-name">{a.filename}</span>
                  <small className="muted">{fmtSize(a.size)}</small>
                </button>
                {canEdit && <button className="icon-btn small" onClick={() => setLinking(linking === a.id ? null : a.id)} aria-label={`${a.filename} Einträgen zuordnen`} title="Einträgen zuordnen">🔗</button>}
                {canEdit && <button className="icon-btn small" onClick={() => remove(a.id, a.filename)} aria-label={`${a.filename} löschen`}>🗑</button>}
                {linking === a.id && <LinkItems doc={a} items={detail.items} onDone={() => { setLinking(null); onChanged(); }} />}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** Entries of a document; older servers only send itemId. */
const docItemIds = (a: Attachment): string[] => a.itemIds ?? (a.itemId ? [a.itemId] : []);

/** Choose the entries of a document (1.5.0): e.g. one booking for the outbound and the return flight. */
function LinkItems({ doc, items, onDone }: { doc: Attachment; items: Item[]; onDone: () => void }) {
  const [chosen, setChosen] = useState<string[]>(docItemIds(doc));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.patch(`/api/attachments/${doc.id}`, { itemIds: chosen });
      onDone();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <div className="link-items wide-line">
      <p className="muted small-print">Gehört zu (mehrere möglich, keiner = ganze Reise):</p>
      {items.map((i) => (
        <label key={i.id} className="check">
          <input type="checkbox" checked={chosen.includes(i.id)} onChange={(e) => setChosen(e.target.checked ? [...chosen, i.id] : chosen.filter((x) => x !== i.id))} />
          {itemTypeInfo(i.type).icon} {i.title} · {fmtDate(i.startLocal, { day: 'numeric', month: 'short' })}
        </label>
      ))}
      <div>
        <button className="btn btn-primary small" onClick={save} disabled={busy}>Speichern</button>{' '}
        <button className="btn btn-ghost small" onClick={onDone} disabled={busy}>Abbrechen</button>
      </div>
      <ErrorBox error={error} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Share tab
// ---------------------------------------------------------------------------
function ShareTab({ detail, onChanged }: { detail: TripDetail; onChanged: () => void }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [users, setUsers] = useState<User[]>([]);
  const [addId, setAddId] = useState('');
  const [addRole, setAddRole] = useState<Role>('editor');
  const [error, setError] = useState<string | null>(null);
  const isOwner = detail.role === 'owner';

  useEffect(() => {
    api.get<User[]>('/api/users').then(setUsers).catch(() => {});
  }, []);

  const candidates = users.filter((u) => !detail.members.some((m) => m.userId === u.id));
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      onChanged();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <div className="stack">
      <section className="card">
        <h3>Mitreisende</h3>
        <ul className="member-list">
          {detail.members.map((m) => (
            <li key={m.userId}>
              <span className="avatar small">{m.displayName.slice(0, 1).toUpperCase()}</span>
              <span className="member-name">{m.displayName}{m.userId === user.id && <small className="muted"> (du)</small>}</span>
              {isOwner && m.userId !== user.id ? (
                <>
                  <select value={m.role} onChange={(e) => run(() => api.put(`/api/trips/${detail.trip.id}/members/${m.userId}`, { role: e.target.value }))}>
                    {Object.entries(ROLE_LABELS).map(([r, l]) => <option key={r} value={r}>{l}</option>)}
                  </select>
                  <button className="icon-btn small" onClick={() => run(() => api.del(`/api/trips/${detail.trip.id}/members/${m.userId}`))} aria-label="Entfernen">✕</button>
                </>
              ) : (
                <span className="badge">{ROLE_LABELS[m.role]}</span>
              )}
            </li>
          ))}
        </ul>
        {isOwner && candidates.length > 0 && (
          <div className="inline-form">
            <select value={addId} onChange={(e) => setAddId(e.target.value)}>
              <option value="">Familienmitglied wählen…</option>
              {candidates.map((u) => <option key={u.id} value={u.id}>{u.displayName}</option>)}
            </select>
            <select value={addRole} onChange={(e) => setAddRole(e.target.value as Role)}>
              <option value="editor">Bearbeiten</option>
              <option value="viewer">Nur ansehen</option>
            </select>
            <button className="btn btn-primary" disabled={!addId} onClick={() => run(async () => { await api.put(`/api/trips/${detail.trip.id}/members/${addId}`, { role: addRole }); setAddId(''); })}>Hinzufügen</button>
          </div>
        )}
        {isOwner && candidates.length === 0 && <p className="muted">Weitere Familienmitglieder legst du unter Einstellungen an.</p>}
        {!isOwner && (
          <button className="btn btn-danger-ghost" onClick={() => confirm('Diese Reise verlassen?') && run(async () => { await api.del(`/api/trips/${detail.trip.id}/members/${user.id}`); navigate('/'); })}>Reise verlassen</button>
        )}
        <ErrorBox error={error} />
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Trip settings
// ---------------------------------------------------------------------------
function TripSettings({ detail, onClose, onSaved }: { detail: TripDetail; onClose: () => void; onSaved: () => void }) {
  const navigate = useNavigate();
  const [title, setTitle] = useState(detail.trip.title);
  const [notes, setNotes] = useState(detail.trip.notes ?? '');
  const [kind, setKind] = useState<TripKind>(detail.trip.kind);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    try {
      await api.patch(`/api/trips/${detail.trip.id}`, { title, kind, notes: notes || null });
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const remove = async () => {
    if (!confirm(`Reise „${detail.trip.title}“ mit allen Einträgen und Dokumenten endgültig löschen?`)) return;
    try {
      await api.del(`/api/trips/${detail.trip.id}`);
      navigate('/');
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <Modal
      title="Reise bearbeiten"
      onClose={onClose}
      footer={
        <>
          {detail.role === 'owner' && <button className="btn btn-danger-ghost" onClick={remove}>Reise löschen</button>}
          <span className="spacer" />
          <button className="btn" onClick={onClose}>Abbrechen</button>
          <button className="btn btn-primary" onClick={save}>Speichern</button>
        </>
      }
    >
      <div className="form">
        <Field label="Name" wide><input value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Art der Reise" wide hint={kind !== 'cruise' && detail.cruises.length > 0 ? 'Die vorhandene Kreuzfahrt bleibt erhalten und sichtbar.' : undefined}><KindPicker value={kind} onChange={(k) => k !== 'auto' && setKind(k)} /></Field>
        <Field label="Notizen" wide><textarea rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      </div>
      <ErrorBox error={error} />
    </Modal>
  );
}

/** Opens the dialog for documents, screenshots and text, then hands the ids with proposals to the review queue. */
function AiImportButton({ tripId, label, onReady, onError }: { tripId: string; label: string; onReady: (ids: string[]) => void; onError: (message: string | null) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="btn btn-primary" onClick={() => setOpen(true)}>{label}</button>
      {open && <AiImportDialog tripId={tripId} onClose={() => setOpen(false)} onReady={onReady} onNotice={onError} />}
    </>
  );
}
