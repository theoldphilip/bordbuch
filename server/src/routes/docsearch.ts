/** Search in the content of a trip's documents (1.6.0); the indexing runs in the scheduler. */
import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../app.ts';
import type { DB } from '../db.ts';
import type { AppConfig } from '../config.ts';
import { effective } from '../ai/providers.ts';
import { requireTripRole, requireUser } from '../auth.ts';
import { DEFAULT_EMBED_MODEL, embed, indexCounts, searchDocuments, type EmbedConfig } from '../docsearch.ts';

/** Embeddings only from a local Ollama; null without one. */
export function embedConfig(db: DB, config: AppConfig, fetchFn: typeof fetch): EmbedConfig | null {
  const url = effective(db, config).providers.ollama.key;
  return url ? { url, model: process.env.OLLAMA_EMBED_MODEL?.trim() || DEFAULT_EMBED_MODEL, fetch: fetchFn } : null;
}

export function registerDocSearchRoutes(app: FastifyInstance, { db, config, ollamaFetch }: Ctx) {
  app.get<{ Params: { tripId: string }; Querystring: { q?: string } }>('/api/trips/:tripId/doc-search', async (req) => {
    const user = requireUser(req);
    requireTripRole(db, req.params.tripId, user.id, 'viewer');
    const q = String(req.query.q ?? '').trim().slice(0, 200);
    const counts = db.prepare('SELECT COUNT(*) AS total, COUNT(x.attachment_id) AS indexed FROM attachments a LEFT JOIN doc_index x ON x.attachment_id = a.id WHERE a.trip_id = ?').get(req.params.tripId) as { total: number; indexed: number };
    const base = { documents: Number(counts.total), indexed: Number(counts.indexed) };
    if (q.length < 2) return { ...base, meaning: false, results: [] };
    // Query embedding with a short wait: when the Mac sleeps, the search still works by words.
    let vector: number[] | null = null;
    const cfg = embedConfig(db, config, ollamaFetch);
    const hasVectors = !!db.prepare("SELECT 1 FROM doc_index x JOIN attachments a ON a.id = x.attachment_id WHERE a.trip_id = ? AND x.status = 'embedded' LIMIT 1").get(req.params.tripId);
    if (cfg && hasVectors) {
      try {
        vector = (await embed(cfg, [q], 5000))[0] ?? null;
      } catch {
        vector = null;
      }
    }
    return { ...base, meaning: !!vector, results: searchDocuments(db, req.params.tripId, q, vector) };
  });
}

export { indexCounts };
