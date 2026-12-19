/**
 * Admin status page (version, backups, storage, expiries, AI, flight data, push, recent problems) and the export of all
 * own trips as ZIP.
 */
import type { FastifyInstance } from 'fastify';
import { readBackupCopy } from '../backup.ts';
import { indexCounts } from '../docsearch.ts';
import { z } from 'zod';
import type { Ctx } from '../app.ts';
import { requireAdmin, requireUser } from '../auth.ts';
import { PROVIDER_LABEL, effective } from '../ai/providers.ts';
import { ollamaStatus } from '../ai/ollama.ts';
import { monthKey, monthUsage } from '../ai/usage.ts';
import { usage as flightUsage } from '../flightdata.ts';
import { readTrainConfig } from '../trainStatus.ts';
import { readHaConfig } from '../homeassistant.ts';
import { checkBackup, expiries, exportEntries, latestBackup, readBackupCheck, readExpirySettings, recentProblems, storage, writeBackupCheck, writeExpirySettings, zipStream } from '../ops.ts';
import { BUILT_AT, VERSION } from '../version.ts';
import { HttpError } from '../util.ts';
import { effectiveMail, readMailStatus } from '../mailin.ts';
import { dateOnly } from '../schemas.ts';

const startedAt = new Date().toISOString();
const todayIn = (tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

export function registerOpsRoutes(app: FastifyInstance, { db, config, uploadDir, ai, flight, apns, ollamaFetch }: Ctx) {
  /** Ollama only when it is configured (address in the settings or .env). */
  const ollama = async () => {
    const p = effective(db, config).providers.ollama;
    return p.key ? ollamaStatus(p.key, p.model, ollamaFetch) : null;
  };

  const status = async () => {
    const today = todayIn(config.defaultTz);
    const backup = latestBackup(config.dataDir);
    const usage = monthUsage(db, monthKey());
    const fl = flight.effective();
    return {
      version: VERSION,
      builtAt: BUILT_AT,
      startedAt,
      schema: (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
      counts: {
        users: Number((db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n),
        trips: Number((db.prepare('SELECT COUNT(*) AS n FROM trips').get() as { n: number }).n),
        documents: Number((db.prepare('SELECT COUNT(*) AS n FROM attachments').get() as { n: number }).n),
      },
      backup: {
        latest: backup ? backup.split('/').at(-1) : null,
        check: readBackupCheck(db),
        // Second place (1.6.0): null when BACKUP_COPY_DIR is not set.
        copy: config.backupCopyDir ? (readBackupCopy(db) ?? { dir: config.backupCopyDir, ok: false, at: null, file: null, uploads: 0, message: 'Noch nicht gelaufen.' }) : null,
      },
      storage: storage(config.dataDir),
      // Content search (1.6.0): documents indexed, with meaning (embeddings from Ollama).
      docIndex: indexCounts(db),
      expiries: expiries(db, config.dataDir, today),
      ai: { active: ai.chain().map((m) => `${PROVIDER_LABEL[m.id]} (${m.extractor.model})`), costThisMonth: usage.total, costComplete: usage.complete, ollama: await ollama() },
      flight: { configured: !!fl.key, used: flightUsage(db).count, limit: fl.monthlyLimit },
      // 1.7.0: Swiss trains always, Deutsche Bahn with access; Home Assistant webhook with the last send.
      train: { db: !!readTrainConfig(db).dbApiKey },
      homeAssistant: (() => {
        const h = readHaConfig(db);
        return h.webhookUrl ? { lastAt: h.lastAt, ok: h.lastOk, error: h.lastError } : null;
      })(),
      mail: { configured: !!effectiveMail(db).config, lastPoll: readMailStatus(db).lastPoll, lastError: readMailStatus(db).lastError },
      push: {
        apns: !!apns,
        webDevices: Number((db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get() as { n: number }).n),
        appDevices: Number((db.prepare('SELECT COUNT(*) AS n FROM apns_devices').get() as { n: number }).n),
      },
      problems: recentProblems(),
    };
  };

  app.get('/api/admin/status', async (req) => {
    requireAdmin(req);
    return status();
  });

  /** Check the newest backup now (otherwise once a day). */
  app.post('/api/admin/backup/check', async (req) => {
    requireAdmin(req);
    const file = latestBackup(config.dataDir);
    if (!file) throw new HttpError(404, 'Es gibt noch kein Backup.');
    const c = checkBackup(file);
    writeBackupCheck(db, c);
    return c;
  });

  /** Expiry date of the app signature (the certificate date is read from the certificate itself). */
  app.put('/api/admin/expiries', async (req) => {
    requireAdmin(req);
    const { appProfile } = z.object({ appProfile: dateOnly.nullable() }).parse(req.body);
    writeExpirySettings(db, { ...readExpirySettings(db), appProfile });
    return status();
  });

  /** All own trips (archive included) as ZIP: reise.json, rueckblick.html and the documents per trip. */
  app.get('/api/export', async (req, reply) => {
    const user = requireUser(req);
    const name = `Reisebuch-Export-${new Date().toISOString().slice(0, 10)}.zip`;
    return reply
      .type('application/zip')
      .header('Content-Disposition', `attachment; filename="${name}"`)
      .header('Cache-Control', 'no-store')
      .send(zipStream(exportEntries(db, user.id, uploadDir, config.defaultTz)));
  });
}
