import { useEffect, useState } from 'react';
import { api, errorMessage } from '../../api.ts';
import { ErrorBox } from '../../components/ui.tsx';

interface Expiry { kind: string; label: string; date: string | null; daysLeft: number | null; action: string }
interface Status {
  version: string;
  builtAt: string | null;
  startedAt: string;
  schema: number;
  counts: { users: number; trips: number; documents: number };
  backup: {
    latest: string | null;
    check: { at: string; file: string; ok: boolean; message: string; size: number } | null;
    /** Second copy (server 1.6.0), null without BACKUP_COPY_DIR. */
    copy?: { dir: string; ok: boolean; at: string | null; file: string | null; uploads: number; message: string } | null;
  };
  /** Content search (server 1.6.0). */
  docIndex?: { documents: number; indexed: number; withMeaning: number };
  storage: { database: number; uploads: { files: number; bytes: number }; backups: { files: number; bytes: number }; diskFree: number | null; diskTotal: number | null };
  expiries: Expiry[];
  ai: { active: string[]; costThisMonth: number; costComplete: boolean; ollama?: { url: string; model: string; reachable: boolean; version: string | null; installed: boolean; loaded: string[]; error: string | null } | null };
  flight: { configured: boolean; used: number; limit: number };
  /** server 1.7.0 */
  train?: { db: boolean };
  homeAssistant?: { lastAt: string | null; ok: boolean | null; error: string | null } | null;
  mail: { configured: boolean; lastPoll: string | null; lastError: string | null };
  push: { apns: boolean; webDevices: number; appDevices: number };
  problems: { at: string; level: string; message: string }[];
}

const mb = (b: number) => (b >= 1e12 ? `${(b / 1e12).toFixed(1)} TB` : b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${(b / 1e6).toFixed(1)} MB`).replace('.', ',');
const when = (iso: string) => new Date(iso).toLocaleString('de-CH', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Admin: everything about the running system on one page. */
export function StatusAdmin() {
  const [s, setS] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [profile, setProfile] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => api.get<Status>('/api/admin/status').then((v) => { setS(v); setProfile(v.expiries.find((e) => e.kind === 'appProfile')?.date ?? ''); }).catch((e) => setError(errorMessage(e)));
  useEffect(() => {
    void load();
  }, []);
  if (!s) return error ? <ErrorBox error={error} /> : null;

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const lowDisk = s.storage.diskFree !== null && s.storage.diskTotal !== null && s.storage.diskFree / s.storage.diskTotal < 0.1;

  return (
    <div className="stack">
      <section className="card">
        <h3>Server</h3>
        <ul className="plain-list">
          <li>Version <strong>{s.version}</strong>{s.builtAt ? `, gebaut ${when(s.builtAt)}` : ''}, Datenbank-Stand {s.schema}</li>
          <li>Läuft seit {when(s.startedAt)}</li>
          <li>{s.counts.users} Konten, {s.counts.trips} Reisen, {s.counts.documents} Dokumente</li>
        </ul>
      </section>

      <section className="card">
        <h3>Ablaufdaten</h3>
        <ul className="plain-list">
          {s.expiries.map((e) => (
            <li key={e.kind} className={e.daysLeft !== null && e.daysLeft <= 60 ? 'text-error' : ''}>
              {e.daysLeft !== null && e.daysLeft <= 60 ? '⚠️' : '✓'} <strong>{e.label}</strong>: {e.date ? `${e.date.split('-').reverse().join('.')} (noch ${e.daysLeft} Tage)` : 'unbekannt'}
              {e.daysLeft !== null && e.daysLeft <= 60 && <div className="muted small-print">{e.action}</div>}
            </li>
          ))}
        </ul>
        <p className="muted small-print">Erinnerung an die Admins 60, 14 und 1 Tag vorher. Das Datum der App-Signatur steht in <code>ios/STAND.md</code> nach jedem Neu-Signieren.</p>
        <div className="row-buttons">
          <label className="field">
            <span className="field-label">Signatur der iPhone-App gültig bis</span>
            <input type="date" value={profile} onChange={(e) => setProfile(e.target.value)} />
          </label>
          <button className="btn btn-ghost" disabled={busy} onClick={() => run(() => api.put('/api/admin/expiries', { appProfile: profile || null }))}>Speichern</button>
        </div>
      </section>

      <section className="card">
        <h3>Daten und Backup</h3>
        <ul className="plain-list">
          <li>Datenbank {mb(s.storage.database)}, Dokumente {s.storage.uploads.files} ({mb(s.storage.uploads.bytes)}), Backups {s.storage.backups.files} ({mb(s.storage.backups.bytes)})</li>
          {s.storage.diskFree !== null && <li className={lowDisk ? 'text-error' : ''}>{lowDisk ? '⚠️ ' : ''}Freier Speicher: {mb(s.storage.diskFree)} von {mb(s.storage.diskTotal ?? 0)}</li>}
          <li>Letztes Backup: {s.backup.latest ?? 'noch keins'}</li>
          {s.backup.copy ? (
            <li className={s.backup.copy.ok ? '' : 'text-error'}>
              {s.backup.copy.ok ? '✓' : '⚠️'} Zweite Sicherung in {s.backup.copy.dir}: {s.backup.copy.ok ? `${s.backup.copy.file}, ${s.backup.copy.uploads} Dokumente${s.backup.copy.at ? `, ${when(s.backup.copy.at)}` : ''}` : s.backup.copy.message}
            </li>
          ) : s.backup.copy === null ? (
            <li className="muted">Keine zweite Sicherung eingerichtet (BACKUP_COPY_DIR).</li>
          ) : null}
          {s.backup.check && (
            <li className={s.backup.check.ok ? '' : 'text-error'}>
              {s.backup.check.ok ? '✓' : '⚠️'} Prüfung {when(s.backup.check.at)} ({s.backup.check.file}): {s.backup.check.message}
            </li>
          )}
        </ul>
        <button className="btn btn-ghost" disabled={busy || !s.backup.latest} onClick={() => run(() => api.post('/api/admin/backup/check'))}>Backup jetzt prüfen</button>
      </section>

      <section className="card">
        <h3>Dienste</h3>
        <ul className="plain-list">
          <li>KI: {s.ai.active.length ? s.ai.active.join(' → ') : 'aus'} · diesen Monat ca. {s.ai.costThisMonth.toFixed(2).replace('.', ',')} ${s.ai.costComplete ? '' : ' (ohne Anbieter ohne Preis)'}</li>
          {s.docIndex && (
            <li>Suche im Inhalt: {s.docIndex.indexed} von {s.docIndex.documents} Dokumenten durchsuchbar{s.docIndex.withMeaning ? `, ${s.docIndex.withMeaning} auch nach Sinn (Ollama)` : ''}</li>
          )}
          {s.ai.ollama && (
            <li className={!s.ai.ollama.reachable || !s.ai.ollama.installed ? 'text-error' : ''}>
              Ollama ({s.ai.ollama.url}):{' '}
              {s.ai.ollama.reachable
                ? `erreichbar${s.ai.ollama.version ? ` (Version ${s.ai.ollama.version})` : ''}, Modell ${s.ai.ollama.model} ${s.ai.ollama.installed ? 'installiert' : '⚠️ nicht installiert (ollama pull)'}, ${s.ai.ollama.loaded.length ? `geladen: ${s.ai.ollama.loaded.join(', ')}` : 'gerade nichts geladen (normal nach einigen Minuten Pause)'}`
                : `⚠️ ${s.ai.ollama.error ?? 'nicht erreichbar'}`}
            </li>
          )}
          <li>Live-Flugstatus: {s.flight.configured ? `an, ${s.flight.used} von ${s.flight.limit} API-Einheiten` : 'aus'}</li>
          {s.train && <li>Live-Zugstatus: Schweiz an, Deutsche Bahn {s.train.db ? 'an' : 'aus (kein Zugang)'}</li>}
          {s.homeAssistant !== undefined && (
            <li className={s.homeAssistant && s.homeAssistant.ok === false ? 'text-error' : ''}>
              Home Assistant: {s.homeAssistant ? (s.homeAssistant.ok === false ? `⚠️ ${s.homeAssistant.error}` : s.homeAssistant.lastAt ? `zuletzt gesendet ${when(s.homeAssistant.lastAt)}` : 'eingerichtet') : 'aus'}
            </li>
          )}
          <li className={s.mail.lastError ? 'text-error' : ''}>Postfach für Buchungen: {s.mail.configured ? `an${s.mail.lastPoll ? `, zuletzt abgerufen ${when(s.mail.lastPoll)}` : ''}${s.mail.lastError ? ` ⚠️ ${s.mail.lastError}` : ''}` : 'aus'}</li>
          <li>Push: Web {s.push.webDevices} Geräte, iPhone-App {s.push.apns ? `${s.push.appDevices} Geräte` : 'aus (kein APNs-Schlüssel)'}</li>
        </ul>
      </section>

      <section className="card">
        <h3>Letzte Warnungen und Fehler</h3>
        {s.problems.length === 0 ? (
          <p className="muted">Keine seit dem letzten Start.</p>
        ) : (
          <ul className="plain-list">
            {s.problems.map((p, n) => (
              <li key={n} className={p.level === 'error' ? 'text-error' : ''}><small className="muted">{when(p.at)}</small> {p.message}</li>
            ))}
          </ul>
        )}
        <p className="muted small-print">Nur seit dem letzten Start des Servers. Das vollständige Protokoll: <code>ssh … logs</code>.</p>
      </section>
      <ErrorBox error={error} />
    </div>
  );
}
