import { useEffect, useState } from 'react';
import { api, errorMessage } from '../../api.ts';
import { ErrorBox } from '../../components/ui.tsx';

interface MailConfig {
  enabled: boolean;
  fromEnv: boolean;
  address: string | null;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  folder: string;
  hasPassword: boolean;
  status: { lastPoll: string | null; lastError: string | null; lastResult: { read: number; unknownSender: number; assigned: number; inbox: number } | null };
}

const when = (iso: string) => new Date(iso).toLocaleString('de-CH', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Admin: the mailbox that booking mails are forwarded to (IMAP). */
export function MailAdmin() {
  const [cfg, setCfg] = useState<MailConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ host: '', port: '993', secure: true, user: '', password: '', folder: 'INBOX', address: '' });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const apply = (c: MailConfig) => {
    setCfg(c);
    setForm({ host: c.host, port: String(c.port), secure: c.secure, user: c.user, password: '', folder: c.folder, address: c.address ?? '' });
  };
  useEffect(() => {
    api.get<MailConfig>('/api/mail/config').then(apply).catch((e) => setError(errorMessage(e)));
  }, []);

  const run = async (fn: () => Promise<MailConfig>, done: string) => {
    setBusy(true);
    setNotice(null);
    try {
      apply(await fn());
      setNotice({ ok: true, text: done });
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };
  if (!cfg) return error ? <ErrorBox error={error} /> : null;
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: k === 'secure' ? e.target.checked : e.target.value });
  const s = cfg.status;

  return (
    <section className="card">
      <h3>Postfach für Buchungsmails</h3>
      <p className="muted">
        Ein eigenes Mail-Postfach (z.&nbsp;B. <code>reisen@…</code>), an das ihr Buchungsbestätigungen weiterleitet. Der Server schaut alle 3 Minuten nach,
        liest neue Mails mit der KI und legt sie in die Reise, deren Daten passen. Ist das nicht eindeutig, landen sie im Posteingang auf der Startseite.
        Gelesen werden nur Mails von Adressen, die jemand unter <em>Konto</em> als eigene eingetragen hat. Erledigte Mails verschiebt der Server in den Ordner „Reisebuch“.
      </p>
      <p className="muted">
        {cfg.enabled ? `Eingerichtet${cfg.fromEnv ? ' (aus der .env)' : ''}: ${cfg.address ?? cfg.user}.` : 'Nicht eingerichtet.'}
        {s.lastPoll && ` Zuletzt abgerufen ${when(s.lastPoll)}`}
        {s.lastResult && `: ${s.lastResult.read} gelesen, ${s.lastResult.assigned} zugeordnet, ${s.lastResult.inbox} im Posteingang, ${s.lastResult.unknownSender} von fremden Absendern ignoriert.`}
      </p>
      {s.lastError && <div className="alert alert-error">Letzter Abruf fehlgeschlagen: {s.lastError}</div>}
      {!cfg.fromEnv && (
        <div className="form">
          <label className="field wide"><span className="field-label">IMAP-Server</span><input value={form.host} onChange={set('host')} placeholder="imap.gmx.net" autoComplete="off" spellCheck={false} /></label>
          <label className="field"><span className="field-label">Port</span><input inputMode="numeric" value={form.port} onChange={set('port')} /></label>
          <label className="field checkbox"><input type="checkbox" checked={form.secure} onChange={set('secure')} /> <span>Verschlüsselt (SSL/TLS)</span></label>
          <label className="field wide"><span className="field-label">Benutzername</span><input value={form.user} onChange={set('user')} autoComplete="off" spellCheck={false} /></label>
          <label className="field wide"><span className="field-label">{cfg.hasPassword ? 'Neues Passwort (leer = bisheriges)' : 'Passwort'}</span><input type="password" value={form.password} onChange={set('password')} autoComplete="new-password" /></label>
          <label className="field"><span className="field-label">Ordner</span><input value={form.folder} onChange={set('folder')} /></label>
          <label className="field"><span className="field-label">Adresse zum Weiterleiten (falls anders als der Benutzername)</span><input value={form.address} onChange={set('address')} placeholder="reisen@example.org" /></label>
          <div className="wide row-buttons">
            <button
              className="btn btn-primary"
              disabled={busy || !form.host.trim() || !form.user.trim() || (!form.password && !cfg.hasPassword)}
              onClick={() =>
                run(
                  () => api.put<MailConfig>('/api/mail/config', { host: form.host.trim(), port: Number(form.port) || 993, secure: form.secure, user: form.user.trim(), password: form.password || undefined, folder: form.folder.trim() || 'INBOX', address: form.address.trim() || null }),
                  'Verbindung geprüft und gespeichert.',
                )
              }
            >
              {busy ? 'Prüft…' : 'Prüfen und speichern'}
            </button>
            {cfg.enabled && <button className="btn btn-ghost" disabled={busy} onClick={() => run(() => api.post<MailConfig>('/api/mail/poll'), 'Abgerufen.')}>Jetzt abrufen</button>}
            {cfg.enabled && <button className="btn btn-danger-ghost" disabled={busy} onClick={() => confirm('Postfach-Einstellungen entfernen?') && run(() => api.put<MailConfig>('/api/mail/config', null), 'Entfernt.')}>Entfernen</button>}
          </div>
        </div>
      )}
      {cfg.fromEnv && cfg.enabled && <button className="btn btn-ghost" disabled={busy} onClick={() => run(() => api.post<MailConfig>('/api/mail/poll'), 'Abgerufen.')}>Jetzt abrufen</button>}
      {notice && <div className={`alert ${notice.ok ? 'alert-ok' : 'alert-error'}`}>{notice.text}</div>}
      <p className="muted small-print">Tipp: ein eigenes Postfach nur dafür anlegen. Bei GMX/Web.de muss IMAP in den Einstellungen des Postfachs eingeschaltet sein; bei Gmail braucht es ein App-Passwort. Die Mails gehen zur Analyse an den eingestellten KI-Anbieter.</p>
    </section>
  );
}
