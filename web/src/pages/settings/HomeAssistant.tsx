import { useEffect, useState } from 'react';
import { api, errorMessage } from '../../api.ts';
import { ErrorBox } from '../../components/ui.tsx';

interface HaConfig {
  configured: boolean;
  webhookHint: string | null;
  lastAt: string | null;
  lastOk: boolean | null;
  lastError: string | null;
}

interface HaTest {
  ok: boolean;
  error: string | null;
  sent: { away: boolean; trip: { title: string; departureAt: string; returnAt: string; byCar: boolean } | null; minutesToDeparture: number | null; ollama: string | null };
  config: HaConfig;
}

const when = (iso: string) => new Date(iso).toLocaleString('de-CH', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** Admin: webhook of Home Assistant (server 1.7.0). Reisebuch sends its state every 5 minutes; nothing comes back. */
export function HomeAssistantAdmin() {
  const [cfg, setCfg] = useState<HaConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [test, setTest] = useState<HaTest | null>(null);

  useEffect(() => {
    api.get<HaConfig>('/api/ha/config').then(setCfg).catch((e) => setError(errorMessage(e)));
  }, []);

  const save = async (webhookUrl: string | null) => {
    setBusy(true);
    setNotice(null);
    try {
      const c = await api.put<HaConfig>('/api/ha/config', { webhookUrl });
      setCfg(c);
      setUrl('');
      setNotice(webhookUrl ? (c.lastOk ? { ok: true, text: 'Gespeichert, Home Assistant hat die erste Meldung angenommen.' } : { ok: false, text: `Gespeichert, aber: ${c.lastError}` }) : { ok: true, text: 'Entfernt.' });
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  const runTest = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const t = await api.post<HaTest>('/api/ha/test', {});
      setTest(t);
      setCfg(t.config);
      setNotice(t.ok ? { ok: true, text: 'Gesendet.' } : { ok: false, text: t.error ?? 'Fehler' });
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  if (!cfg) return error ? <ErrorBox error={error} /> : null;

  return (
    <section className="card">
      <h3>Home Assistant</h3>
      <p className="muted">
        Reisebuch meldet alle 5 Minuten an einen Webhook in Home Assistant, ob gerade eine Reise läuft, wann die nächste beginnt (erster Schritt) und endet, ob sie mit dem
        eigenen Auto beginnt (Parkplatz als erster Schritt) und ob Ollama erreichbar ist. Damit kann Home Assistant die Heizung absenken, die Anwesenheit simulieren, das Auto bis
        zur Abfahrt laden und melden, wenn Reisebuch nicht mehr antwortet. Gezählt werden deine Reisen (ohne Archiv). Nicht gesendet: Buchungsnummern, Preise, Dokumente, Namen.
      </p>
      <p className="muted">
        {cfg.configured
          ? `Eingerichtet: ${cfg.webhookHint}. ${cfg.lastAt ? `Zuletzt gesendet ${when(cfg.lastAt)}${cfg.lastOk === false ? `, Fehler: ${cfg.lastError}` : ', angenommen'}.` : ''}`
          : 'Nicht eingerichtet. In Home Assistant eine Automation mit dem Auslöser „Webhook“ anlegen und deren Adresse hier eintragen.'}
      </p>
      <label className="field">
        <span className="field-label">{cfg.configured ? 'Neue Webhook-Adresse' : 'Webhook-Adresse'}</span>
        <input type="url" autoComplete="off" spellCheck={false} value={url} placeholder="http://homeassistant.local:8123/api/webhook/…" onChange={(e) => setUrl(e.target.value)} />
      </label>
      <div className="row-buttons">
        <button className="btn btn-primary" disabled={busy || !url.trim()} onClick={() => save(url.trim())}>Speichern</button>
        {cfg.configured && <button className="btn btn-ghost" disabled={busy} onClick={runTest}>Jetzt senden</button>}
        {cfg.configured && (
          <button className="btn btn-danger-ghost" disabled={busy} onClick={() => confirm('Verbindung zu Home Assistant entfernen?') && save(null)}>
            Entfernen
          </button>
        )}
      </div>
      {notice && <div className={`alert ${notice.ok ? 'alert-ok' : 'alert-error'}`}>{notice.text}</div>}
      {test && (
        <ul className="muted small-print">
          <li>Unterwegs: {test.sent.away ? 'ja' : 'nein'}</li>
          <li>{test.sent.trip ? `Reise: ${test.sent.trip.title}, los ${when(test.sent.trip.departureAt)}, zurück ${when(test.sent.trip.returnAt)}${test.sent.trip.byCar ? ', mit dem eigenen Auto' : ''}` : 'Keine Reise in den nächsten 60 Tagen'}</li>
          <li>Ollama: {test.sent.ollama ?? 'nicht eingerichtet'}</li>
        </ul>
      )}
    </section>
  );
}
