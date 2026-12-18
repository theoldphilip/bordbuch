import { useEffect, useState } from 'react';
import { api, errorMessage } from '../../api.ts';
import { useAuth } from '../../App.tsx';
import type { User } from '../../types.ts';
import { ErrorBox, Field } from '../../components/ui.tsx';

export function ProfileSettings() {
  const { user, setUser, logout } = useAuth();
  const [displayName, setDisplayName] = useState(user.displayName);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const saveProfile = async () => {
    setError(null);
    setMsg(null);
    try {
      const u = await api.patch<User>('/api/me', {
        displayName,
        ...(newPassword ? { currentPassword, newPassword } : {}),
      });
      setUser(u);
      setCurrentPassword('');
      setNewPassword('');
      setMsg(newPassword ? 'Gespeichert. Andere Geräte wurden abgemeldet.' : 'Gespeichert.');
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const [exporting, setExporting] = useState(false);
  const exportZip = async () => {
    setExporting(true);
    setError(null);
    try {
      const res = await api.raw('GET', '/api/export');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Reisebuch-Export-${new Date().toISOString().slice(0, 10)}.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setExporting(false);
    }
  };

  return (
    <section className="card form">
      <h3 className="wide">Mein Profil</h3>
      <Field label="Anzeigename" wide><input value={displayName} onChange={(e) => setDisplayName(e.target.value)} /></Field>
      <Field label="Aktuelles Passwort"><input type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} autoComplete="current-password" /></Field>
      <Field label="Neues Passwort"><input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} autoComplete="new-password" /></Field>
      <div className="wide btn-row">
        <button className="btn btn-primary" onClick={saveProfile}>Speichern</button>
        <button className="btn btn-danger-ghost" onClick={logout}>Abmelden</button>
      </div>
      {msg && <div className="alert alert-ok wide">{msg}</div>}
      <ErrorBox error={error} />
      <p className="muted small-print wide">Angemeldet als {user.username}</p>
      <AutoArchive />
      <AutoApply />
      <MailAddresses />
      <div className="wide stack">
        <h3>Meine Reisen exportieren</h3>
        <p className="muted small-print">Alle deine Reisen (auch im Archiv) als ZIP: je Reise die Daten (JSON), der Rückblick zum Drucken und alle Dokumente. Als Sicherung unabhängig von der Synology.</p>
        <div><button className="btn" onClick={exportZip} disabled={exporting}>{exporting ? 'Wird erstellt…' : '📦 Export herunterladen'}</button></div>
      </div>
    </section>
  );
}

/** Own mail addresses: booking mails forwarded from them to the travel mailbox are read and filed for this account. */
function MailAddresses() {
  const [info, setInfo] = useState<{ enabled: boolean; address: string | null } | null>(null);
  const [text, setText] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.get<{ enabled: boolean; address: string | null }>('/api/mail/info').then(setInfo).catch(() => setInfo(null));
    api.get<{ mailAddresses?: string[] }>('/api/me/settings').then((s) => setText((s.mailAddresses ?? []).join('\n'))).catch(() => {});
  }, []);
  if (!info?.enabled) return null;
  const save = async () => {
    setMsg(null);
    setError(null);
    try {
      const list = text.split(/[\s,;]+/).map((a) => a.trim()).filter(Boolean);
      const s = await api.patch<{ mailAddresses: string[] }>('/api/me/settings', { mailAddresses: list });
      setText(s.mailAddresses.join('\n'));
      setMsg('Gespeichert.');
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <div className="wide stack">
      <h3>Buchungsmails weiterleiten</h3>
      <p className="muted small-print">
        Leite Buchungsbestätigungen an <strong>{info.address ?? 'das Reisebuch-Postfach'}</strong> weiter. Die KI liest sie und legt sie in die passende Reise; sonst landen sie im Posteingang auf der Startseite.
        Gelesen werden nur Mails von deinen eigenen Adressen (höchstens 5, eine pro Zeile):
      </p>
      <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="name@example.com" spellCheck={false} />
      <div><button className="btn" onClick={save}>Adressen speichern</button></div>
      {msg && <div className="alert alert-ok">{msg}</div>}
      <ErrorBox error={error} />
    </div>
  );
}

/** Past trips to the archive automatically (own setting, default on). */
function AutoArchive() {
  const [on, setOn] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.get<{ autoArchive?: boolean }>('/api/me/settings').then((s) => setOn(s.autoArchive ?? true)).catch(() => setOn(null));
  }, []);
  if (on === null) return null;
  const toggle = async (v: boolean) => {
    setOn(v);
    setError(null);
    try {
      await api.patch('/api/me/settings', { autoArchive: v });
    } catch (err) {
      setOn(!v);
      setError(errorMessage(err));
    }
  };
  return (
    <div className="wide stack">
      <h3>Vergangene Reisen</h3>
      <label className="check">
        <input type="checkbox" checked={on} onChange={(e) => toggle(e.target.checked)} />
        Automatisch ins Archiv, am Tag nach dem letzten Reisetag
      </label>
      <p className="muted small-print">Nur für dich; Mitreisende entscheiden selbst. Im Archiv bleibt alles erhalten (Kosten nachtragen, Rückblick). Holst du eine Reise zurück, bleibt sie draußen.</p>
      <ErrorBox error={error} />
    </div>
  );
}

/** Safe proposals from the background applied without review (own setting, default off, 1.5.0). */
function AutoApply() {
  const [on, setOn] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.get<{ autoApply?: boolean }>('/api/me/settings').then((s) => setOn(s.autoApply ?? false)).catch(() => setOn(null));
  }, []);
  if (on === null) return null;
  const toggle = async (v: boolean) => {
    setOn(v);
    setError(null);
    try {
      await api.patch('/api/me/settings', { autoApply: v });
    } catch (err) {
      setOn(!v);
      setError(errorMessage(err));
    }
  };
  return (
    <div className="wide stack">
      <h3>Dokumente automatisch übernehmen</h3>
      <label className="check">
        <input type="checkbox" checked={on} onChange={(e) => toggle(e.target.checked)} />
        Sichere Vorschläge ohne Prüfen übernehmen
      </label>
      <p className="muted small-print">Gilt für Buchungsmails und Dokumente aus dem Teilen-Menü der iPhone-App. „Sicher“ heißt: nur neue Einträge, die KI ist sich bei allen sicher, keine Warnungen, keine Kreuzfahrt. Alles andere wartet wie bisher unter Dokumente. Du bekommst eine Mitteilung und kannst es dort rückgängig machen.</p>
      <ErrorBox error={error} />
    </div>
  );
}
