import { useEffect, useState } from 'react';
import { api, errorMessage } from '../../api.ts';
import { ErrorBox } from '../../components/ui.tsx';

interface TrainConfig {
  dbConfigured: boolean;
  dbClientHint: string | null;
  sbb: boolean;
}

/** Admin: Deutsche Bahn access for the live train status (server 1.7.0). Swiss trains need nothing. */
export function TrainStatusAdmin() {
  const [cfg, setCfg] = useState<TrainConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [clientId, setClientId] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    api.get<TrainConfig>('/api/train-status/config').then(setCfg).catch((e) => setError(errorMessage(e)));
  }, []);

  const put = async (body: unknown, done: string) => {
    setBusy(true);
    setNotice(null);
    try {
      setCfg(await api.put<TrainConfig>('/api/train-status/config', body));
      setNotice({ ok: true, text: done });
      setClientId('');
      setApiKey('');
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  if (!cfg) return error ? <ErrorBox error={error} /> : null;

  return (
    <section className="card">
      <h3>Live-Zugstatus</h3>
      <p className="muted">
        Für Züge mit Zugnummer und Abfahrtsbahnhof fragt der Server ab 3 h vor Abfahrt Verspätung, Gleis und Ausfall ab: alle 30 min, in der letzten Stunde alle 5 min.
        Ein neues Gleis landet im Eintrag (die anderen bekommen die übliche Mitteilung), Verspätungen ab 5 min und Ausfälle kommen als Mitteilung. Gesendet werden nur
        Zugnummer, Bahnhof und Uhrzeit.
      </p>
      <p className="muted">
        <strong>Schweiz:</strong> immer an (transport.opendata.ch, ohne Schlüssel). <strong>Deutschland:</strong>{' '}
        {cfg.dbConfigured ? `an (Client-ID endet auf ${cfg.dbClientHint?.slice(1)}).` : 'aus, braucht einen Zugang zu den Schnittstellen „OpenBoards“ und „StaDa - Station Data“ der Deutschen Bahn.'}
      </p>
      {!cfg.dbConfigured && (
        <ol className="muted small-print">
          <li>Auf developers.deutschebahn.com ein Konto anlegen und anmelden.</li>
          <li>Unter „Anwendungen“ eine neue Anwendung anlegen (Name z. B. „Reisebuch“).</li>
          <li>Im Katalog die APIs „OpenBoards“ (Abfahrten) und „StaDa - Station Data“ (Bahnhofssuche) öffnen und beide mit dieser Anwendung abonnieren (kostenloser Tarif).</li>
          <li>In der Anwendung Client-ID und API-Key kopieren und hier eintragen.</li>
        </ol>
      )}
      <label className="field">
        <span className="field-label">DB Client-ID</span>
        <input autoComplete="off" spellCheck={false} value={clientId} onChange={(e) => setClientId(e.target.value)} />
      </label>
      <label className="field">
        <span className="field-label">DB API-Key</span>
        <input type="password" autoComplete="off" spellCheck={false} value={apiKey} placeholder="wird vor dem Speichern geprüft" onChange={(e) => setApiKey(e.target.value)} />
      </label>
      <div className="row-buttons">
        <button className="btn btn-primary" disabled={busy || !clientId.trim() || !apiKey.trim()} onClick={() => put({ dbClientId: clientId.trim(), dbApiKey: apiKey.trim() }, 'Zugang geprüft und gespeichert.')}>
          {busy ? 'Prüft…' : 'Prüfen und speichern'}
        </button>
        {cfg.dbConfigured && (
          <button className="btn btn-danger-ghost" disabled={busy} onClick={() => confirm('Zugang zur Deutschen Bahn entfernen?') && put({ dbClientId: null, dbApiKey: null }, 'Zugang entfernt.')}>
            Zugang entfernen
          </button>
        )}
      </div>
      {notice && <div className={`alert ${notice.ok ? 'alert-ok' : 'alert-error'}`}>{notice.text}</div>}
      <p className="muted small-print">Daten: Deutsche Bahn (OpenBoards, StaDa), SBB über transport.opendata.ch. Live-Daten gibt es nur für Abfahrten von Bahnhöfen in Deutschland und der Schweiz.</p>
    </section>
  );
}
