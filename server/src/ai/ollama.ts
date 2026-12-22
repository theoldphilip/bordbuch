/**
 * Ollama (local model on a computer in the home network) as AI provider, via its own HTTP API (/api/chat). It cannot
 * search the web and cannot read PDFs: the server turns a PDF into text first; a scanned PDF (no text) and, with a
 * model without image support, photos are refused with a clear message, so the next provider in the chain (Claude)
 * steps in. The same happens when the answer does not fit the schema. Nothing leaves the home network.
 */
import { extractText, getDocumentProxy } from 'unpdf';
import { createGenericExtractor, parseJson, type Part, type Primitives } from './generic.ts';
import { jsonSchemaOf, providerHttpError, type FetchFn } from './openai.ts';
import { ExtractionError, type Extractor } from './types.ts';
import { recordUsage } from './usage.ts';

const LABEL = 'Ollama';
/** Local models are slow, the first call also loads the model: allow 10 minutes. */
const TIMEOUT_MS = 600_000;
/** With a photo at most 2 minutes, then the next provider steps in (1.11.1). A good vision model needs about 30 seconds. */
const IMAGE_TIMEOUT_MS = 120_000;
/** Local models tend to fill in today's date when the picture shows none, without saying so. Repeated at the end of the request. */
export const IMAGE_HINT =
  'Wichtig bei Bildern: Prüfe, ob im Bild wirklich ein Datum (Tag und Monat) steht. Steht keines da, setze bei allen Einträgen confidence auf "low" und schreibe in warnings: "Im Bild steht kein Datum, bitte das Datum prüfen." Uhrzeiten allein sind kein Datum. confirmation nur, wenn eine Buchungsnummer im Bild steht, sonst null; eine Zug- oder Flugnummer ist keine Buchungsnummer. Bei Zügen: Neben der Zugnummer steht oft die Fahrtrichtung ("nach …", "Richtung …"), das ist der Endbahnhof des Zuges und NICHT das Ziel des Reisenden. to (und das Ziel in title) ist der Bahnhof, der bei der Ankunftszeit dieses Zuges steht; bei einem Umstieg ist das der Bahnhof, an dem der nächste Zug abfährt. Zu jedem Zug gehört in details platform mit dem Gleis, das in der Zeile der Abfahrtszeit steht ("Gl. 9" wird "9"). seat nur, wenn ein Sitzplatz genannt ist.';
/** Context window. Ollama's default (a few thousand tokens) is too small for a booking with many days. */
const NUM_CTX = 32_768;
/** Fewer characters than this from a PDF = scan without text. */
const MIN_PDF_TEXT = 40;

/** Normalizes the address the admin enters: http(s), no trailing slash, no path. */
export function ollamaBase(url: string): string {
  return url.trim().replace(/\/+$/, '').replace(/\/api$/, '');
}

export async function pdfText(data: Buffer): Promise<string> {
  try {
    const doc = await getDocumentProxy(new Uint8Array(data));
    const { text } = await extractText(doc, { mergePages: true });
    return String(text).replace(/[ \t]+\n/g, '\n').trim();
  } catch {
    throw new ExtractionError(`${LABEL}: Das PDF konnte nicht gelesen werden.`);
  }
}

async function request(fetchFn: FetchFn, base: string, path: string, body?: unknown, timeout = TIMEOUT_MS): Promise<any> {
  let res: Response;
  try {
    res = await fetchFn(`${base}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
  } catch (err) {
    const e = err as Error;
    if (e.name === 'TimeoutError') throw new ExtractionError(`${LABEL}: keine Antwort in ${Math.round(timeout / 60_000)} Minuten (Modell zu langsam oder zu groß).`);
    throw new ExtractionError(`Keine Verbindung zu ${LABEL} unter ${base}. Läuft der Mac, und ist Ollama im Netz erreichbar (OLLAMA_HOST=0.0.0.0)? (${e.message})`);
  }
  const text = await res.text();
  if (res.status === 404 && /not found/i.test(text)) throw new ExtractionError(`${LABEL}: Das Modell ist auf dem Mac nicht installiert (ollama pull …).`);
  if (!res.ok) throw providerHttpError(LABEL, res.status, text);
  try {
    return JSON.parse(text);
  } catch {
    throw new ExtractionError(`${LABEL}: unerwartete Antwort. Ist ${base} wirklich Ollama?`);
  }
}

const sameModel = (a: string, b: string) => a === b || a === `${b}:latest` || `${a}:latest` === b;

/** Model for photos (receipts, screenshots) when the main model cannot read images (1.6.0). Used only if installed. */
export const DEFAULT_VISION_MODEL = 'qwen3-vl:8b';
/** Tried in this order (1.11.1). Same size, but the instruct variant answers directly instead of thinking for minutes. */
export const VISION_MODELS = ['qwen3-vl:8b-instruct', DEFAULT_VISION_MODEL];

export function createOllamaPrimitives(opts: { url: string; model: string; visionModel?: string | null; fetch?: FetchFn }): Primitives {
  const fetchFn = opts.fetch ?? fetch;
  const base = ollamaBase(opts.url);
  /** A model set by the admin wins; otherwise the first installed one of the list. */
  const chosenVision = (opts.visionModel ?? process.env.OLLAMA_VISION_MODEL ?? '').trim();
  const visionModels = chosenVision ? [chosenVision] : VISION_MODELS;
  const caps = new Map<string, Promise<string[]>>();
  /** What a model can do ("vision", "thinking", …), asked once. Older Ollama versions do not say: then nothing extra. */
  const capabilitiesOf = (model: string) => {
    let p = caps.get(model);
    if (!p) {
      p = request(fetchFn, base, '/api/show', { model }, 60_000)
        .then((r) => (Array.isArray(r?.capabilities) ? (r.capabilities as string[]) : []))
        .catch((err) => {
          caps.delete(model);
          throw err;
        });
      caps.set(model, p);
    }
    return p;
  };
  const capabilities = () => capabilitiesOf(opts.model);
  /** The vision model, if it is installed and can read images; else null. */
  const visionFallback = async (): Promise<string | null> => {
    try {
      const tags = await request(fetchFn, base, '/api/tags', undefined, 30_000);
      const names: string[] = (tags?.models ?? []).map((m: any) => String(m?.name ?? m?.model ?? ''));
      for (const m of visionModels) {
        if (sameModel(m, opts.model) || !names.some((n) => sameModel(n, m))) continue;
        if ((await capabilitiesOf(m)).includes('vision')) return m;
      }
      return null;
    } catch {
      return null;
    }
  };

  return {
    model: opts.model,

    async structured({ system, parts, schema, maxTokens }) {
      let can = await capabilities();
      let model = opts.model;
      if ((parts as Part[]).some((p) => p.type !== 'text' && p.type !== 'pdf') && !can.includes('vision')) {
        const vision = await visionFallback();
        if (vision) {
          model = vision;
          can = await capabilitiesOf(vision);
        }
      }
      const texts: string[] = [];
      const images: string[] = [];
      for (const p of parts as Part[]) {
        if (p.type === 'text') texts.push(p.text);
        else if (p.type === 'pdf') {
          const text = await pdfText(p.data);
          if (text.length < MIN_PDF_TEXT) throw new ExtractionError(`${LABEL}: „${p.filename}“ enthält keinen Text (gescannt?).`);
          texts.push(`Inhalt der PDF-Datei "${p.filename}" (als Text):\n\n${text}`);
        } else {
          if (!can.includes('vision')) throw new ExtractionError(`${LABEL}: Das Modell ${opts.model} kann keine Bilder lesen (und ${visionModels[0]} ist nicht installiert).`);
          texts.push(`(Bild: ${p.filename})`);
          images.push(p.data.toString('base64'));
        }
      }
      if (images.length) texts.push(IMAGE_HINT);
      const res = await request(fetchFn, base, '/api/chat', {
        model,
        stream: false,
        format: jsonSchemaOf(schema),
        ...(can.includes('thinking') ? { think: false } : {}),
        options: { num_ctx: NUM_CTX, num_predict: maxTokens, temperature: 0 },
        messages: [
          { role: 'system', content: `${system}\n\nAntworte ausschließlich mit JSON nach dem vorgegebenen Schema.` },
          { role: 'user', content: texts.join('\n\n'), ...(images.length ? { images } : {}) },
        ],
      }, images.length ? IMAGE_TIMEOUT_MS : TIMEOUT_MS);
      recordUsage('ollama', model, { input: res?.prompt_eval_count ?? 0, output: res?.eval_count ?? 0 });
      const text = String(res?.message?.content ?? '').trim();
      if (res?.done_reason === 'length') throw new ExtractionError(`${LABEL}: Die Antwort wurde abgeschnitten (zu viele Daten).`);
      if (!text) throw new ExtractionError(`${LABEL}: leere Antwort.`);
      return parseJson(text, schema);
    },

    async search() {
      throw new ExtractionError(`${LABEL} kann nicht im Internet suchen.`);
    },

    async check() {
      const tags = await request(fetchFn, base, '/api/tags', undefined, 30_000);
      const names: string[] = (tags?.models ?? []).map((m: any) => String(m?.name ?? m?.model ?? ''));
      if (!names.some((n) => sameModel(n, opts.model))) {
        throw new ExtractionError(`${LABEL}: Das Modell ${opts.model} ist auf dem Mac nicht installiert (ollama pull ${opts.model}).${names.length ? ` Vorhanden: ${names.slice(0, 8).join(', ')}.` : ''}`);
      }
    },
  };
}

export const createOllamaExtractor = (opts: { url: string; model: string; fetch?: FetchFn }): Extractor => createGenericExtractor(createOllamaPrimitives(opts));

export interface OllamaStatus {
  url: string;
  model: string;
  reachable: boolean;
  version: string | null;
  /** The configured model is installed on the Mac (ollama pull). */
  installed: boolean;
  /** Models in memory right now (Ollama unloads them after a few idle minutes; empty is normal). */
  loaded: string[];
  error: string | null;
}

/** For the admin status page (1.5.0): is Ollama reachable, is the model there, what is loaded. Short timeouts, never throws. */
export async function ollamaStatus(url: string, model: string, fetchFn: FetchFn = fetch): Promise<OllamaStatus> {
  const base = ollamaBase(url);
  const get = async (p: string) => {
    const res = await fetchFn(`${base}${p}`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as any;
  };
  const result: OllamaStatus = { url: base, model, reachable: false, version: null, installed: false, loaded: [], error: null };
  try {
    const v = await get('/api/version');
    result.reachable = true;
    result.version = typeof v?.version === 'string' ? v.version : null;
    const tags = await get('/api/tags');
    result.installed = (tags?.models ?? []).some((m: any) => sameModel(String(m?.name ?? m?.model ?? ''), model));
    const ps = await get('/api/ps');
    result.loaded = (ps?.models ?? []).map((m: any) => String(m?.name ?? m?.model ?? '')).filter(Boolean);
  } catch (err) {
    result.error = result.reachable ? `Antwort unvollständig (${(err as Error).message})` : `Nicht erreichbar (${(err as Error).message})`;
  }
  return result;
}
