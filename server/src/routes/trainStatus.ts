/**
 * Live train status: admin settings for the Deutsche Bahn access (tested before saving, never returned) and the
 * current status of the trains of a trip for the apps. Swiss trains need no setup.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../app.ts';
import { checkDb, readTrainConfig, readTrainStatus, writeTrainConfig } from '../trainStatus.ts';
import { connectionsForUser } from '../trainConnections.ts';
import { buffersForUser } from '../liveBuffer.ts';
import { requireAdmin, requireTripRole, requireUser } from '../auth.ts';
import { HttpError } from '../util.ts';

const token = z.string().trim().min(8, 'Zu kurz.').max(200).regex(/^\S+$/, 'Keine Leerzeichen erlaubt.');
const configInput = z.object({ dbClientId: token.nullish(), dbApiKey: token.nullish() });

export function registerTrainStatusRoutes(app: FastifyInstance, { db, trainFetch, config }: Ctx) {
  const view = () => {
    const c = readTrainConfig(db);
    return {
      dbConfigured: !!c.dbClientId && !!c.dbApiKey,
      dbClientHint: c.dbClientId ? `…${c.dbClientId.slice(-4)}` : null,
      sbb: true,
    };
  };

  app.get('/api/train-status/config', async (req) => {
    requireAdmin(req);
    return view();
  });

  /** Both values together set the DB access (tested first); both null remove it. */
  app.put('/api/train-status/config', async (req) => {
    requireAdmin(req);
    const input = configInput.parse(req.body ?? {});
    if (input.dbClientId === null && input.dbApiKey === null) {
      writeTrainConfig(db, { dbClientId: null, dbApiKey: null });
      return view();
    }
    if (!input.dbClientId || !input.dbApiKey) throw new HttpError(400, 'Bitte Client-ID und API-Key zusammen eintragen.');
    const next = { dbClientId: input.dbClientId, dbApiKey: input.dbApiKey };
    try {
      await checkDb(next, trainFetch);
    } catch (err) {
      throw new HttpError(400, `Nicht übernommen. ${(err as Error).message}`);
    }
    writeTrainConfig(db, next);
    return view();
  });

  /** Live status of all trains of a trip: {itemId: status}. */
  app.get<{ Params: { tripId: string } }>('/api/trips/:tripId/train-status', async (req) => {
    const user = requireUser(req);
    requireTripRole(db, req.params.tripId, user.id, 'viewer');
    const ids = db.prepare("SELECT id FROM items WHERE trip_id = ? AND type = 'train'").all(req.params.tripId) as { id: string }[];
    const out: Record<string, unknown> = {};
    for (const { id } of ids) {
      const s = readTrainStatus(db, id);
      if (s) {
        const { notifiedDelay: _a, notifiedCancelled: _b, stationId: _c, stopId: _d, ...rest } = s as any;
        out[id] = rest;
      }
    }
    return { enabled: true, db: view().dbConfigured, trains: out, connections: connectionsForUser(db, req.params.tripId, user.id, config.defaultTz) };
  });

  /** Live buffer of trains and flights to the next fixed time (1.11.0): {itemId: buffer}. */
  app.get<{ Params: { tripId: string } }>('/api/trips/:tripId/live-buffers', async (req) => {
    const user = requireUser(req);
    requireTripRole(db, req.params.tripId, user.id, 'viewer');
    return { buffers: buffersForUser(db, req.params.tripId, user.id, config.defaultTz) };
  });
}
