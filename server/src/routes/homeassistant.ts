/**
 * Home Assistant settings (admin): webhook address, test send with a preview of what is sent.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../app.ts';
import { requireAdmin } from '../auth.ts';
import { haState, readHaConfig, sendHaState, webhookHint, writeHaConfig } from '../homeassistant.ts';
import { HttpError } from '../util.ts';

const input = z.object({
  webhookUrl: z
    .string()
    .trim()
    .max(300)
    .regex(/^https?:\/\/[^\s/]+\/api\/webhook\/[A-Za-z0-9_-]{8,}$/, 'Adresse wie http://homeassistant.local:8123/api/webhook/<id> (id mindestens 8 Zeichen).')
    .nullable(),
});

export function registerHomeAssistantRoutes(app: FastifyInstance, { db, config, haFetch, haOllama }: Ctx) {
  const view = () => {
    const c = readHaConfig(db);
    return { configured: !!c.webhookUrl, webhookHint: webhookHint(c.webhookUrl), lastAt: c.lastAt, lastOk: c.lastOk, lastError: c.lastError };
  };

  app.get('/api/ha/config', async (req) => {
    requireAdmin(req);
    return view();
  });

  /** Saving sends once at once; a failing first send is reported but the address is kept (HA may be restarting). */
  app.put('/api/ha/config', async (req) => {
    const user = requireAdmin(req);
    const { webhookUrl } = input.parse(req.body ?? {});
    const current = readHaConfig(db);
    writeHaConfig(db, { ...current, webhookUrl, userId: webhookUrl ? user.id : null, lastAt: null, lastOk: null, lastError: null });
    if (webhookUrl) await sendHaState(db, config.defaultTz, haFetch, await haOllama());
    return view();
  });

  /** Sends now and shows what was sent. */
  app.post('/api/ha/test', async (req) => {
    requireAdmin(req);
    const c = readHaConfig(db);
    if (!c.webhookUrl) throw new HttpError(409, 'Home Assistant ist nicht eingerichtet.');
    const ollama = await haOllama();
    const result = await sendHaState(db, config.defaultTz, haFetch, ollama);
    return { ...result, sent: haState(db, c.userId, config.defaultTz, Date.now(), ollama), config: view() };
  });
}
