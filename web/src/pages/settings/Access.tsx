import { useEffect, useState } from 'react';
import { api, errorMessage } from '../../api.ts';
import { ErrorBox } from '../../components/ui.tsx';

interface SignIn {
  id: string;
  deviceName: string | null;
  createdAt: string;
  lastUsedAt: string;
  current: boolean;
}

const when = (iso: string) => new Date(iso).toLocaleString('de-CH', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Own sign-ins (server 1.8.0): devices to sign out and access for programs, e.g. an assistant that creates trips. */
export function AccessSettings() {
  const [list, setList] = useState<SignIn[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ name: string; token: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = () => api.get<SignIn[]>('/api/me/tokens').then(setList).catch((e) => setError(errorMessage(e)));
  useEffect(() => {
    load();
  }, []);

  const create = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const r = await api.post<{ token: string; deviceName: string }>('/api/me/tokens', { name: name.trim() });
      setMade({ name: r.deviceName, token: r.token });
      setName('');
      await load();
    } catch (err) {
      setNotice(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (s: SignIn) => {
    if (!confirm(`„${s.deviceName ?? 'Ohne Namen'}“ abmelden? Der Zugang gilt danach nicht mehr.`)) return;
    try {
      await api.del(`/api/me/tokens/${s.id}`);
      await load();
    } catch (err) {
      setNotice(errorMessage(err));
    }
  };

  const copy = async () => {
    if (!made) return;
    try {
      await navigator.clipboard.writeText(made.token);
      setNotice('Kopiert.');
    } catch {
      setNotice('Kopieren ging nicht, bitte von Hand markieren.');
    }
  };

  if (!list) return error ? <ErrorBox error={error} /> : null;

  return (
    <>
      <section className="card">
        <h3>Angemeldet</h3>
        <p className="muted">Alle Geräte und Programme, die mit deinem Konto angemeldet sind. Abmelden macht den Zugang sofort ungültig.</p>
        <ul className="plain-list">
          {list.map((s) => (
            <li key={s.id} className="row-between">
              <span>
                <strong>{s.deviceName ?? 'Ohne Namen'}</strong>
                {s.current && <span className="muted"> · dieses Gerät</span>}
                <br />
                <span className="muted small-print">seit {when(s.createdAt)}, zuletzt {when(s.lastUsedAt)}</span>
              </span>
              {!s.current && <button className="btn btn-danger-ghost" onClick={() => remove(s)}>Abmelden</button>}
            </li>
          ))}
        </ul>
      </section>
      <section className="card">
        <h3>Zugang für ein Programm</h3>
        <p className="muted">
          Für ein Programm oder einen Assistenten (z. B. Claude), das über die Schnittstelle Reisen für dich anlegt. Es darf alles, was du darfst, bis du es hier abmeldest. Den
          Schlüssel siehst du nur einmal: kopieren und nur an das Programm geben.
        </p>
        <label className="field">
          <span className="field-label">Name</span>
          <input value={name} maxLength={60} placeholder="z. B. Claude" onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="row-buttons">
          <button className="btn btn-primary" disabled={busy || !name.trim()} onClick={create}>Zugang anlegen</button>
        </div>
        {made && (
          <div className="alert alert-ok">
            Schlüssel für „{made.name}“ (wird nicht noch einmal gezeigt):
            <input readOnly value={made.token} onFocus={(e) => e.target.select()} style={{ fontFamily: 'monospace', marginTop: 6 }} />
            <div className="row-buttons">
              <button className="btn btn-ghost" onClick={copy}>Kopieren</button>
              <button className="btn btn-ghost" onClick={() => setMade(null)}>Fertig</button>
            </div>
          </div>
        )}
        {notice && <div className="alert">{notice}</div>}
      </section>
    </>
  );
}
