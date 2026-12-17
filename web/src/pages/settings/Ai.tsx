import { useEffect, useState } from 'react';
import { api, errorMessage } from '../../api.ts';
import { ErrorBox } from '../../components/ui.tsx';

type ProviderId = 'anthropic' | 'openai' | 'gemini' | 'ollama';
interface ProviderState {
  id: ProviderId;
  label: string;
  configured: boolean;
  source: 'settings' | 'env' | null;
  keyHint: string | null;
  model: string;
  defaultModel: string;
}
interface AiConfig {
  configurable: boolean;
  primary: ProviderId;
  fallback: boolean;
  providers: ProviderState[];
  active: { id: ProviderId; label: string; model: string }[];
}
interface CheckResult {
  model: string;
  results: { id: ProviderId; label: string; model: string; ok: boolean; error: string | null }[];
}

const WHERE: Record<ProviderId, { site: string; hint: string }> = {
  anthropic: { site: 'console.anthropic.com', hint: 'Settings → API Keys' },
  openai: { site: 'platform.openai.com', hint: 'API keys' },
  gemini: { site: 'aistudio.google.com', hint: 'Get API key' },
  ollama: { site: '', hint: '' },
};
const local = (id: ProviderId) => id === 'ollama';

/** Admin: keys and models of Claude, ChatGPT and Gemini (Ollama: address), primary provider and fallback, connection test. */
export function AiAdmin() {
  const [cfg, setCfg] = useState<AiConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [keys, setKeys] = useState<Partial<Record<ProviderId, string>>>({});
  const [models, setModels] = useState<Partial<Record<ProviderId, string>>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [check, setCheck] = useState<CheckResult | null>(null);

  useEffect(() => {
    api.get<AiConfig>('/api/ai/config').then(setCfg).catch((e) => setError(errorMessage(e)));
  }, []);

  const put = async (body: unknown, what: string, done: string) => {
    setBusy(what);
    setNotice(null);
    setCheck(null);
    try {
      setCfg(await api.put<AiConfig>('/api/ai/config', body));
      setNotice({ ok: true, text: done });
      return true;
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
      return false;
    } finally {
      setBusy(null);
    }
  };

  const saveKey = async (p: ProviderState) => {
    const key = keys[p.id]?.trim();
    if (!key) return;
    const what = local(p.id) ? 'Adresse' : 'Schlüssel';
    if (await put({ providers: { [p.id]: { key } } }, `key-${p.id}`, `${p.label}: ${what} geprüft und gespeichert.`)) setKeys((k) => ({ ...k, [p.id]: '' }));
  };
  const removeKey = (p: ProviderState) => {
    const what = local(p.id) ? 'Adresse' : 'Schlüssel';
    if (!confirm(`${what} von ${p.label} aus den Einstellungen entfernen?`)) return;
    void put({ providers: { [p.id]: { key: null } } }, `key-${p.id}`, `${p.label}: ${what} entfernt.`);
  };
  const saveModel = (p: ProviderState) => {
    const model = models[p.id]?.trim() ?? '';
    void put({ providers: { [p.id]: { model: model || null } } }, `model-${p.id}`, `${p.label}: Modell ${model || p.defaultModel} eingestellt.`);
  };

  const test = async () => {
    setBusy('check');
    setNotice(null);
    setCheck(null);
    try {
      setCheck(await api.post<CheckResult>('/api/ai/check'));
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  };

  if (!cfg) return error ? <ErrorBox error={error} /> : null;
  const configured = cfg.providers.filter((p) => p.configured);

  return (
    <>
      <section className="card">
        <h3>KI für Dokumente, Recherche und Prüfen</h3>
        {cfg.active.length ? (
          <p className="muted">
            Aktiv: <strong>{cfg.active.map((a) => `${a.label} (${a.model})`).join(' → ')}</strong>.
            {cfg.active.length > 1 ? ' Fällt der erste aus (Fehler, Limit, kein Guthaben), springt der nächste ein.' : ''} Hochgeladene Dokumente und
            die Daten für Recherche und Prüfen gehen an diesen Anbieter.
          </p>
        ) : (
          <p className="muted">Keine KI eingerichtet. Trage unten mindestens einen Schlüssel ein.</p>
        )}
        {!cfg.configurable && <p className="muted">In dieser Umgebung ist die KI fest eingestellt.</p>}
        <label className="field">
          <span className="field-label">Hauptanbieter</span>
          <select value={cfg.primary} disabled={!cfg.configurable || !!busy} onChange={(e) => put({ primary: e.target.value }, 'primary', 'Hauptanbieter geändert.')}>
            {cfg.providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
                {p.configured ? '' : local(p.id) ? ' (keine Adresse)' : ' (kein Schlüssel)'}
              </option>
            ))}
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={cfg.fallback} disabled={!cfg.configurable || !!busy} onChange={(e) => put({ fallback: e.target.checked }, 'fallback', e.target.checked ? 'Ausweich ist an.' : 'Ausweich ist aus.')} />
          Ausweich: bei einem Fehler die anderen Anbieter mit Schlüssel versuchen
        </label>
        <div>
          <button className="btn" onClick={test} disabled={!!busy || configured.length === 0}>{busy === 'check' ? 'Prüft…' : 'Verbindung testen'}</button>
        </div>
        {check && (
          <ul className="plain-list">
            {check.results.map((r) => (
              <li key={r.id} className={r.ok ? '' : 'text-error'}>
                {r.ok ? '✓' : '✗'} {r.label} ({r.model}){r.ok ? ': Verbindung steht.' : `: ${r.error}`}
              </li>
            ))}
            {check.results.length === 0 && <li>✓ Verbindung steht ({check.model}).</li>}
          </ul>
        )}
        {notice && <div className={`alert ${notice.ok ? 'alert-ok' : 'alert-error'}`}>{notice.text}</div>}
      </section>

      {cfg.providers.map((p) => (
        <section className="card" key={p.id}>
          <h3>{p.label}</h3>
          {local(p.id) ? (
            <>
              <p className="muted">
                {p.configured ? `Eingerichtet: ${p.keyHint}${p.source === 'env' ? ' (aus der .env auf dem Server)' : ''}.` : 'Nicht eingerichtet.'} Ein Modell auf einem
                Rechner im Heimnetz (z.&nbsp;B. Mac mini): kostenlos, die Unterlagen verlassen das Haus nicht. Ollama liest Buchungsmails, PDFs mit Text,
                prüft Reisen und schlägt Packlisten vor. Was es nicht kann, übernimmt mit eingeschaltetem Ausweich der nächste Anbieter: Websuche
                (Recherche, Reisetag-Abfrage), gescannte PDFs, Fotos (außer mit Bild-Modell wie <code>gemma3:12b</code>), und Antworten, die nicht
                passen. Ist der Rechner aus, springt der Ausweich ebenfalls ein.
              </p>
              <p className="muted small-print">
                Auf dem Mac: Ollama installieren, im Terminal <code>ollama pull {p.defaultModel}</code>, in den Ollama-Einstellungen „Expose Ollama to the
                network“ einschalten (ältere Versionen: <code>launchctl setenv OLLAMA_HOST 0.0.0.0</code>, Ollama neu starten). Der Mac braucht eine feste
                IP-Adresse; Adresse hier: <code>http://&lt;IP&gt;:11434</code>.
              </p>
            </>
          ) : (
            <p className="muted">
              {p.configured
                ? `Schlüssel eingerichtet (endet auf ${p.keyHint?.slice(1)}${p.source === 'env' ? ', aus der .env auf dem Server' : ''}).`
                : `Kein Schlüssel. Einen API-Schlüssel bekommst du auf ${WHERE[p.id].site} unter „${WHERE[p.id].hint}“.`}
            </p>
          )}
          {cfg.configurable && (
            <>
              <label className="field">
                <span className="field-label">{local(p.id) ? (p.configured ? 'Neue Adresse' : 'Adresse') : p.configured ? 'Neuer Schlüssel' : 'API-Schlüssel'}</span>
                <input
                  type={local(p.id) ? 'url' : 'password'}
                  autoComplete="off"
                  spellCheck={false}
                  value={keys[p.id] ?? ''}
                  placeholder={local(p.id) ? 'http://192.168.1.20:11434' : 'wird vor dem Speichern geprüft'}
                  onChange={(e) => setKeys((k) => ({ ...k, [p.id]: e.target.value }))}
                />
              </label>
              <div className="row-buttons">
                <button className="btn btn-primary" onClick={() => saveKey(p)} disabled={!!busy || !keys[p.id]?.trim()}>{busy === `key-${p.id}` ? 'Prüft…' : 'Prüfen und speichern'}</button>
                {p.source === 'settings' && <button className="btn btn-danger-ghost" onClick={() => removeKey(p)} disabled={!!busy}>{local(p.id) ? 'Adresse entfernen' : 'Schlüssel entfernen'}</button>}
              </div>
              <label className="field">
                <span className="field-label">Modell (leer = {p.defaultModel})</span>
                <input value={models[p.id] ?? (p.model === p.defaultModel ? '' : p.model)} placeholder={p.defaultModel} spellCheck={false} onChange={(e) => setModels((m) => ({ ...m, [p.id]: e.target.value }))} />
              </label>
              <div>
                <button className="btn btn-ghost" onClick={() => saveModel(p)} disabled={!!busy || models[p.id] === undefined}>Modell speichern</button>
              </div>
            </>
          )}
        </section>
      ))}
      <AiUsage />
      <p className="muted small-print">
        Schlüssel werden auf dem Server in der Datenbank gespeichert (auch in den täglichen Backups) und nie wieder angezeigt. Gib sie nur über die
        verschlüsselte Verbindung ein (VPN oder https://…:8444).
      </p>
    </>
  );
}

interface UsageRow { provider: ProviderId; label: string; model: string; calls: number; input: number; output: number; searches: number; cost: number | null }
interface UsageMonth { month: string; rows: UsageRow[]; total: number; complete: boolean }
interface UsageView {
  current: UsageMonth;
  previous: UsageMonth;
  prices: Partial<Record<ProviderId, { input: number; output: number; search?: number } | null>>;
  monthlyBudget: number | null;
  missingPrices: string[];
}

const tokens = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(2).replace('.', ',')} Mio.` : n >= 1000 ? `${Math.round(n / 1000)} Tsd.` : String(n));
const usd = (n: number) => `${n.toFixed(2).replace('.', ',')} $`;
const monthName = (m: string) => new Date(`${m}-15`).toLocaleDateString('de-CH', { month: 'long', year: 'numeric' });

/** Admin: tokens and estimated cost per month and provider, prices for ChatGPT/Gemini, monthly budget with warning. */
function AiUsage() {
  const [u, setU] = useState<UsageView | null>(null);
  const [budget, setBudget] = useState('');
  const [prices, setPrices] = useState<Record<string, { input: string; output: string }>>({});
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    api.get<UsageView>('/api/ai/usage').then((v) => {
      setU(v);
      setBudget(v.monthlyBudget !== null ? String(v.monthlyBudget) : '');
      setPrices(Object.fromEntries((['openai', 'gemini'] as const).map((id) => [id, { input: String(v.prices[id]?.input ?? ''), output: String(v.prices[id]?.output ?? '') }])));
    }).catch(() => {});
  }, []);
  if (!u) return null;
  const save = async () => {
    const num = (s: string) => (s.trim() === '' ? null : Number(s.replace(',', '.')));
    const p: Record<string, { input: number; output: number } | null> = {};
    for (const [id, v] of Object.entries(prices)) {
      const i = num(v.input);
      const o = num(v.output);
      p[id] = i === null || o === null || Number.isNaN(i) || Number.isNaN(o) ? null : { input: i, output: o };
    }
    try {
      setU(await api.put<UsageView>('/api/ai/usage/settings', { prices: p, monthlyBudget: num(budget) }));
      setNotice({ ok: true, text: 'Gespeichert.' });
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    }
  };
  const table = (m: UsageMonth) => (
    <>
      <h4>{monthName(m.month)}: {m.rows.length ? `ca. ${usd(m.total)}${m.complete ? '' : ' (ohne Anbieter ohne Preis)'}` : 'keine Nutzung'}</h4>
      {m.rows.length > 0 && (
        <ul className="plain-list">
          {m.rows.map((r) => (
            <li key={`${r.provider}-${r.model}`}>
              {r.label} ({r.model}): {r.calls} Anfragen, {tokens(r.input)} Tokens rein, {tokens(r.output)} raus{r.searches ? `, ${r.searches} Websuchen` : ''} · {r.cost !== null ? usd(r.cost) : 'Preis fehlt'}
            </li>
          ))}
        </ul>
      )}
    </>
  );
  return (
    <section className="card">
      <h3>Verbrauch und Kosten</h3>
      {table(u.current)}
      {u.previous.rows.length > 0 && table(u.previous)}
      <p className="muted small-print">
        Schätzung aus den gezählten Tokens. Claude-Preise sind hinterlegt (Opus 5.5: 4 $ / 20 $ je Mio. Tokens, Websuche 10 $ je 1000), Ollama kostet
        nichts. Maßgeblich ist die Abrechnung des Anbieters.
      </p>
      {u.missingPrices.length > 0 && <div className="alert alert-error">Für {u.missingPrices.join(' und ')} fehlen die Preise; deren Kosten zählen noch nicht mit.</div>}
      {(['openai', 'gemini'] as const).map((id) => (
        <div className="row-buttons" key={id}>
          <label className="field">
            <span className="field-label">{id === 'openai' ? 'ChatGPT' : 'Gemini'}: $ je Mio. Tokens rein</span>
            <input inputMode="decimal" value={prices[id]?.input ?? ''} onChange={(e) => setPrices({ ...prices, [id]: { ...prices[id]!, input: e.target.value } })} />
          </label>
          <label className="field">
            <span className="field-label">raus</span>
            <input inputMode="decimal" value={prices[id]?.output ?? ''} onChange={(e) => setPrices({ ...prices, [id]: { ...prices[id]!, output: e.target.value } })} />
          </label>
        </div>
      ))}
      <label className="field">
        <span className="field-label">Monatsbudget in $ (leer = keins; Mitteilung bei 80 % und 100 %)</span>
        <input inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} />
      </label>
      <div><button className="btn" onClick={save}>Speichern</button></div>
      {notice && <div className={`alert ${notice.ok ? 'alert-ok' : 'alert-error'}`}>{notice.text}</div>}
    </section>
  );
}
