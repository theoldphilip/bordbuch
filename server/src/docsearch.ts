/**
 * Search in the content of a trip's documents (1.6.0). Each document is cut into text pieces once (PDF text, mail and text files,
 * plus what the analysis read, so photos are found by their content too). With Ollama in the home network every piece also gets an
 * embedding (bge-m3), so a search finds pieces by meaning ("wann muss ich am Hafen sein"); without it the search is by words.
 * Nothing leaves the home network: embeddings come only from the local Ollama.
 */
import fs from 'node:fs';
import path from 'node:path';
import { simpleParser } from 'mailparser';
import type { DB } from './db.ts';
import { classifyFile } from './ai/files.ts';
import { ollamaBase, pdfText } from './ai/ollama.ts';
import type { NormalizedExtraction } from './ai/types.ts';

type Row = Record<string, any>;

export const DEFAULT_EMBED_MODEL = 'bge-m3';
const CHUNK = 900;
const OVERLAP = 150;
/** At most this many documents per indexing round (PDF reading and embeddings take a moment). */
const PER_ROUND = 5;

export interface EmbedConfig {
  url: string;
  model: string;
  fetch: typeof fetch;
}

export interface DocHit {
  attachmentId: string;
  filename: string;
  snippet: string;
  score: number;
  /** words: found by the words of the query, meaning: by similarity, both */
  how: 'words' | 'meaning' | 'both';
}

/** Splits text into overlapping pieces at word boundaries. */
export function chunkText(text: string): string[] {
  const clean = text.replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  if (!clean) return [];
  const out: string[] = [];
  let pos = 0;
  while (pos < clean.length) {
    let end = Math.min(clean.length, pos + CHUNK);
    if (end < clean.length) {
      const space = clean.lastIndexOf(' ', end);
      if (space > pos + CHUNK / 2) end = space;
    }
    out.push(clean.slice(pos, end).trim());
    if (end >= clean.length) break;
    pos = Math.max(end - OVERLAP, pos + 1);
    const next = clean.indexOf(' ', pos);
    if (next > 0 && next < end) pos = next + 1;
  }
  return out.filter(Boolean);
}

/** What the analysis read, as text: summary, kind and the proposed entries (titles, places, providers, numbers). */
export function analysisText(raw: string | null): string {
  if (!raw) return '';
  try {
    const a = JSON.parse(raw) as NormalizedExtraction;
    const lines = [a.documentKind, a.summary];
    for (const d of a.items ?? []) {
      lines.push([d.title, d.startLocal, d.endLocal, d.location, d.provider, d.confirmation, d.notes].filter(Boolean).join(' · '));
    }
    if (a.cruise) lines.push([a.cruise.shipName, a.cruise.cruiseLine, a.cruise.cabin, a.cruise.bookingRef].filter(Boolean).join(' · '));
    return lines.filter(Boolean).join('\n');
  } catch {
    return '';
  }
}

/** Plain text of a stored file, or '' (photos, unreadable files). */
export async function fileText(file: string, mime: string, filename: string): Promise<string> {
  const kind = classifyFile(mime, filename);
  const data = fs.readFileSync(file);
  try {
    if (kind === 'pdf') return await pdfText(data);
    if (kind === 'text') {
      if (mime === 'message/rfc822' || filename.toLowerCase().endsWith('.eml')) {
        const m = await simpleParser(data);
        return [m.subject, m.text || (typeof m.html === 'string' ? m.html.replace(/<[^>]+>/g, ' ') : '')].filter(Boolean).join('\n');
      }
      const text = data.toString('utf8');
      return /html?$/i.test(filename) || mime.includes('html') ? text.replace(/<[^>]+>/g, ' ') : text;
    }
  } catch {
    /* unreadable: index only the analysis */
  }
  return '';
}

export async function embed(cfg: EmbedConfig, input: string[], timeout = 120_000): Promise<number[][]> {
  const res = await cfg.fetch(`${ollamaBase(cfg.url)}/api/embed`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: cfg.model, input }),
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) throw new Error(`Ollama /api/embed: HTTP ${res.status}`);
  const body = (await res.json()) as { embeddings?: number[][] };
  if (!Array.isArray(body.embeddings) || body.embeddings.length !== input.length) throw new Error('Ollama /api/embed: unerwartete Antwort');
  return body.embeddings;
}

const toBlob = (v: number[]) => Buffer.from(new Float32Array(v).buffer);
const fromBlob = (b: Uint8Array) => new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4);

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/**
 * Indexes documents that are not indexed yet (analysis finished or never started), and adds embeddings to pieces indexed without
 * them once Ollama is there. Returns how many documents were handled. Never throws for one document.
 */
export async function indexDocuments(db: DB, uploadDir: string, embedCfg: EmbedConfig | null, log?: (m: string) => void): Promise<number> {
  const todo = db
    .prepare(
      `SELECT a.* FROM attachments a LEFT JOIN doc_index x ON x.attachment_id = a.id
       WHERE (x.attachment_id IS NULL AND (a.analysis_status IS NULL OR a.analysis_status <> 'pending'))
          ${embedCfg ? "OR (x.status = 'text' AND x.model IS NULL)" : ''}
       ORDER BY a.created_at DESC LIMIT ?`,
    )
    .all(PER_ROUND) as Row[];
  let done = 0;
  for (const a of todo) {
    try {
      const indexed = db.prepare('SELECT 1 FROM doc_index WHERE attachment_id = ?').get(a.id);
      let chunks: string[];
      if (indexed) {
        chunks = (db.prepare('SELECT text FROM doc_chunks WHERE attachment_id = ? ORDER BY idx').all(a.id) as Row[]).map((r) => r.text);
      } else {
        const text = [a.filename, await fileText(path.join(uploadDir, a.stored_name), a.mime, a.filename), analysisText(a.analysis)].filter(Boolean).join('\n\n');
        chunks = chunkText(text).slice(0, 200);
      }
      let vectors: number[][] | null = null;
      if (embedCfg && chunks.length) {
        try {
          vectors = await embed(embedCfg, chunks);
        } catch (err) {
          log?.(`Suche: Einbettung für ${a.filename} nicht möglich (${(err as Error).message})`);
        }
      }
      db.exec('BEGIN');
      try {
        db.prepare('DELETE FROM doc_chunks WHERE attachment_id = ?').run(a.id);
        const ins = db.prepare('INSERT INTO doc_chunks (attachment_id, idx, text, embedding) VALUES (?, ?, ?, ?)');
        chunks.forEach((c, i) => ins.run(a.id, i, c, vectors ? toBlob(vectors[i]!) : null));
        db.prepare('INSERT INTO doc_index (attachment_id, status, model, indexed_at) VALUES (?, ?, ?, ?) ON CONFLICT(attachment_id) DO UPDATE SET status = excluded.status, model = excluded.model, indexed_at = excluded.indexed_at')
          .run(a.id, vectors ? 'embedded' : 'text', vectors ? embedCfg!.model : null, new Date().toISOString());
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      done++;
    } catch (err) {
      log?.(`Suche: ${a.filename} nicht indexiert (${(err as Error).message})`);
    }
  }
  return done;
}

/** A document was analysed again: index it again. */
export const forgetIndex = (db: DB, attachmentId: string) => db.prepare('DELETE FROM doc_index WHERE attachment_id = ?').run(attachmentId);

const words = (q: string) => [...new Set(q.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2))];

function snippetOf(text: string, terms: string[]): string {
  const lower = text.toLowerCase();
  const at = terms.map((t) => lower.indexOf(t)).filter((i) => i >= 0).sort((a, b) => a - b)[0];
  const start = at === undefined ? 0 : Math.max(0, at - 70);
  const s = text.slice(start, start + 220).replace(/\s+/g, ' ').trim();
  return `${start > 0 ? '…' : ''}${s}${start + 220 < text.length ? '…' : ''}`;
}

/** Best piece per document: by words (every word of the query found) and, with a query embedding, by meaning. */
export function searchDocuments(db: DB, tripId: string, q: string, queryVector: number[] | null): DocHit[] {
  const terms = words(q);
  if (!terms.length && !queryVector) return [];
  const rows = db
    .prepare('SELECT c.attachment_id, c.text, c.embedding, a.filename FROM doc_chunks c JOIN attachments a ON a.id = c.attachment_id WHERE a.trip_id = ?')
    .all(tripId) as Row[];
  const best = new Map<string, DocHit>();
  for (const r of rows) {
    const lower = `${r.filename}\n${r.text}`.toLowerCase();
    const found = terms.filter((t) => lower.includes(t)).length;
    const byWords = terms.length > 0 && found === terms.length;
    const sim = queryVector && r.embedding ? cosine(queryVector, fromBlob(r.embedding)) : 0;
    const byMeaning = sim >= 0.55;
    if (!byWords && !byMeaning) continue;
    const score = Math.round(((byWords ? 1 : found / Math.max(terms.length, 1) * 0.5) + sim) * 1000) / 1000;
    const prev = best.get(r.attachment_id);
    if (prev && prev.score >= score) continue;
    best.set(r.attachment_id, { attachmentId: r.attachment_id, filename: r.filename, snippet: snippetOf(r.text, terms), score, how: byWords && byMeaning ? 'both' : byWords ? 'words' : 'meaning' });
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, 20);
}

export function indexCounts(db: DB): { documents: number; indexed: number; withMeaning: number } {
  const n = (sql: string) => Number((db.prepare(sql).get() as { n: number }).n);
  return {
    documents: n('SELECT COUNT(*) AS n FROM attachments'),
    indexed: n('SELECT COUNT(*) AS n FROM doc_index'),
    withMeaning: n("SELECT COUNT(*) AS n FROM doc_index WHERE status = 'embedded'"),
  };
}
