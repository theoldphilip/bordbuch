import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { ZodError } from 'zod';
import type { AppConfig } from './config.ts';
import { openDb, type DB } from './db.ts';
import { authenticate } from './auth.ts';
import { startDailyBackup } from './backup.ts';
import { HttpError, nowIso } from './util.ts';
import { registerAuthRoutes } from './routes/auth.ts';
import { registerTripRoutes } from './routes/trips.ts';
import { registerCruiseRoutes } from './routes/cruises.ts';
import { registerItemRoutes } from './routes/items.ts';
import { registerAttachmentRoutes } from './routes/attachments.ts';
import { registerDocumentRoutes } from './routes/documents.ts';
import { registerReviewRoutes, runAutoReviewTick } from './routes/review.ts';
import { registerPushRoutes } from './routes/push.ts';
import { BUILT_AT, VERSION } from './version.ts';
import { registerCertificateRoutes } from './routes/certificate.ts';
import { registerPlaceLookupRoutes } from './routes/placeLookup.ts';
import { createWebPushSender, loadVapid, type PushSender } from './push.ts';
import { apnsConfigFromEnv, createApnsSender, type ApnsSender } from './apns.ts';
import { runReminderTick } from './reminderRunner.ts';
import type { Extractor } from './ai/types.ts';
import { buildChain, chainExtractor, defaultFactory, PROVIDER_LABEL, type ChainMember, type ExtractorFactory } from './ai/providers.ts';
import { registerAiConfigRoutes, registerAiUsageRoutes } from './routes/aiConfig.ts';
import { registerPackingRoutes, registerWeatherRoutes } from './routes/packing.ts';
import { registerExtraRoutes, runAutoArchiveTick, runReadinessTick } from './routes/extras.ts';
import { registerOpsRoutes } from './routes/ops.ts';
import { registerEntryRoutes } from './routes/entry.ts';
import { embedConfig, registerDocSearchRoutes } from './routes/docsearch.ts';
import { indexDocuments } from './docsearch.ts';
import { recordProblem, runBackupCheck, runExpiryTick } from './ops.ts';
import { monthKey, monthUsage, readPriceSettings, setUsageSink, writeUsage } from './ai/usage.ts';
import { deliverToUser } from './push.ts';
import { createAeroDataBox, DEFAULT_HOST, readFlightConfig, type FlightDataClient, type FlightDataConfig } from './flightdata.ts';
import { runFlightTick } from './flightStatus.ts';
import { registerFlightStatusRoutes } from './routes/flightStatus.ts';
import { runTrainTick } from './trainStatus.ts';
import { runConnectionTick } from './trainConnections.ts';
import { runBufferTick } from './liveBuffer.ts';
import { runClaimTick } from './claims.ts';
import { registerTrainStatusRoutes } from './routes/trainStatus.ts';
import { runDeadlineTick } from './deadlines.ts';
import { readHaConfig, sendHaState } from './homeassistant.ts';
import { registerHomeAssistantRoutes } from './routes/homeassistant.ts';
import { ollamaStatus as haOllamaStatus } from './ai/ollama.ts';
import { effective as aiEffective } from './ai/providers.ts';
import { registerLiveActivityRoutes } from './routes/liveActivity.ts';
import { runLiveActivityTick } from './liveActivity.ts';
import { effectiveMail, imapSource, runMailTick, writeMailStatus, type MailSourceFactory, type MailTickResult } from './mailin.ts';
import { registerMailRoutes } from './routes/mail.ts';

export { VERSION };

export interface Ctx {
  db: DB;
  config: AppConfig;
  uploadDir: string;
  /** The AI: current() is null when no provider has a key. reload() after the admin changed keys or providers. */
  ai: AiHub;
  /** Live flight status service: client() is null when no key is set. */
  flight: FlightHub;
  /** fetch for Open-Meteo (weather); tests pass a stand-in. */
  weatherFetch: typeof fetch;
  /** ECB exchange rates (1.6.0); injectable for tests. */
  fxFetch: typeof fetch;
  /** fetch for the Ollama status on the admin page (1.5.0); tests pass a stand-in. */
  ollamaFetch: typeof fetch;
  /** Deutsche Bahn / SBB live data (1.7.0); injectable for tests. */
  trainFetch: typeof fetch;
  /** Home Assistant webhook (1.7.0); injectable for tests. */
  haFetch: typeof fetch;
  /** Ollama state for the Home Assistant message: 'ok', 'down' or null when Ollama is not set up. */
  haOllama: () => Promise<'ok' | 'down' | null>;
  sender: PushSender;
  /** Native iPhone app push; null when no APNs key is configured. */
  apns: ApnsSender | null;
  /** Booking mails: poll() fetches the mailbox once (does nothing while a round runs or no mailbox is set). */
  mail: MailHub;
}

export interface MailHub {
  factory: MailSourceFactory;
  poll(): Promise<MailTickResult | null>;
}

export interface AiHub {
  current(): Extractor | null;
  /** The providers in the order they are tried (empty when tests inject a fixed extractor). */
  chain(): ChainMember[];
  reload(): void;
  /** false when tests inject a fixed extractor: then settings do not change it. */
  readonly configurable: boolean;
  readonly factory: ExtractorFactory;
}

export interface FlightHub {
  client(): FlightDataClient | null;
  effective(): { key: string | null; host: string; monthlyLimit: number };
  reload(): void;
  readonly configurable: boolean;
  readonly factory: (c: FlightDataConfig) => FlightDataClient;
}

/** Default monthly cap in API units (AeroDataBox Basic has 400 with a hard limit; leave room for key checks). */
export const DEFAULT_FLIGHT_LIMIT = 380;

export async function buildApp(config: AppConfig, opts: { logger?: boolean; dbFile?: string; backups?: number; extractor?: Extractor | null; aiFactory?: ExtractorFactory; flightClient?: FlightDataClient | null; flightFactory?: (c: FlightDataConfig) => FlightDataClient; weatherFetch?: typeof fetch; fxFetch?: typeof fetch; ollamaFetch?: typeof fetch; trainFetch?: typeof fetch; haFetch?: typeof fetch; pushSender?: PushSender; apnsSender?: ApnsSender | null; mailFactory?: MailSourceFactory; scheduler?: boolean } = {}) {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const uploadDir = path.join(config.dataDir, 'uploads');
  fs.mkdirSync(uploadDir, { recursive: true });
  const db = openDb(opts.dbFile ?? path.join(config.dataDir, 'bordbuch.db'));
  const factory = opts.aiFactory ?? defaultFactory();
  let current: Extractor | null = null;
  let members: ChainMember[] = [];
  // Set once the logger exists. Info, not a warning: with Ollama a change of provider is normal (web search, scans).
  let aiLog: (message: string) => void = () => {};
  const ai: AiHub =
    opts.extractor !== undefined
      ? { current: () => opts.extractor ?? null, chain: () => [], reload: () => {}, configurable: false, factory }
      : {
          current: () => current,
          chain: () => members,
          reload: () => {
            members = buildChain(db, config, factory);
            current = chainExtractor(members, (m) => aiLog(m));
          },
          configurable: true,
          factory,
        };
  ai.reload();

  const flightFactory = opts.flightFactory ?? ((c: FlightDataConfig) => createAeroDataBox(c));
  const flightEffective = () => {
    const s = readFlightConfig(db);
    return { key: s.key || config.flightDataKey || null, host: s.host || config.flightDataHost || DEFAULT_HOST, monthlyLimit: s.monthlyLimit ?? DEFAULT_FLIGHT_LIMIT };
  };
  let flightClient: FlightDataClient | null = null;
  const flight: FlightHub =
    opts.flightClient !== undefined
      ? { client: () => opts.flightClient ?? null, effective: flightEffective, reload: () => {}, configurable: false, factory: flightFactory }
      : {
          client: () => flightClient,
          effective: flightEffective,
          reload: () => {
            const e = flightEffective();
            flightClient = e.key ? flightFactory({ key: e.key, host: e.host }) : null;
          },
          configurable: true,
          factory: flightFactory,
        };
  flight.reload();
  const sender = opts.pushSender ?? createWebPushSender(loadVapid(db, process.env.PUSH_SUBJECT?.trim() || 'mailto:bordbuch@example.com'));
  // APNs: tests pass their own sender (or null); otherwise from the environment. A broken key must not stop the server.
  let apns: ApnsSender | null = null;
  let apnsProblem: string | null = null;
  if (opts.apnsSender !== undefined) apns = opts.apnsSender;
  else {
    const apnsConfig = apnsConfigFromEnv();
    try {
      apns = apnsConfig ? createApnsSender(apnsConfig) : null;
    } catch (err) {
      apnsProblem = `APNs-Schlüssel unbrauchbar, Push für die iPhone-App ist aus: ${(err as Error).message}`;
    }
  }
  let mailRunning: Promise<MailTickResult | null> | null = null;
  const mail: MailHub = {
    factory: opts.mailFactory ?? imapSource,
    poll() {
      if (mailRunning) return mailRunning;
      const c = effectiveMail(db).config;
      if (!c) return Promise.resolve(null);
      mailRunning = (async () => {
        const at = nowIso();
        try {
          const source = await mail.factory(c);
          const result = await runMailTick({ db, uploadDir, defaultTz: config.defaultTz, extractor: ai.current(), senders: { sender, apns }, source, maxBytes: config.maxUploadMb * 1024 * 1024 });
          writeMailStatus(db, { lastPoll: at, lastError: null, lastResult: result });
          return result;
        } catch (err) {
          const message = (err as Error).message ?? String(err);
          writeMailStatus(db, { lastPoll: at, lastError: message.slice(0, 300), lastResult: null });
          recordProblem('warn', `Postfach: ${message}`);
          return null;
        } finally {
          mailRunning = null;
        }
      })();
      return mailRunning;
    },
  };
  const ollamaFetch = opts.ollamaFetch ?? fetch;
  const haOllama = async (): Promise<'ok' | 'down' | null> => {
    const p = aiEffective(db, config).providers.ollama;
    if (!p.key) return null;
    return (await haOllamaStatus(p.key, p.model, ollamaFetch)).reachable ? 'ok' : 'down';
  };
  const ctx: Ctx = {
    db, config, uploadDir, ai, flight, sender, apns, mail, weatherFetch: opts.weatherFetch ?? fetch, fxFetch: opts.fxFetch ?? fetch, ollamaFetch,
    trainFetch: opts.trainFetch ?? fetch, haFetch: opts.haFetch ?? fetch, haOllama,
  };

  // AI usage: summed per month; when the estimated cost passes 80 % and 100 % of the admin's budget, admins get a message (once each).
  setUsageSink((provider, model, u) => {
    writeUsage(db, provider, model, u);
    const { monthlyBudget } = readPriceSettings(db);
    if (!monthlyBudget) return;
    const month = monthKey();
    const total = monthUsage(db, month).total;
    for (const level of [100, 80]) {
      if (total < (monthlyBudget * level) / 100) continue;
      for (const { id } of db.prepare('SELECT id FROM users WHERE is_admin = 1').all() as { id: string }[]) {
        const fresh = db.prepare('INSERT OR IGNORE INTO push_log (user_id, key, sent_at) VALUES (?, ?, ?)').run(id, `ai-budget:${month}:${level}`, new Date().toISOString());
        if (Number(fresh.changes) === 0) continue;
        void deliverToUser(db, { sender, apns }, id, {
          title: level === 100 ? '💸 KI-Budget erreicht' : '💸 KI-Budget zu 80 % verbraucht',
          body: `Geschätzte KI-Kosten diesen Monat: ${total.toFixed(2)} $ von ${monthlyBudget.toFixed(2)} $.`,
          url: '/settings/ki',
          tag: `ai-budget:${month}`,
        }).catch(() => {});
      }
      break;
    }
  });

  const app: FastifyInstance = Fastify({
    // Warnings and errors also go to the admin's status page (last 30, in memory).
    logger: opts.logger
      ? {
          level: 'info',
          hooks: {
            logMethod(args: unknown[], method: (...a: unknown[]) => void, level: number) {
              if (level >= 40) {
                const msg = args.find((a) => typeof a === 'string') as string | undefined;
                const err = (args[0] as { err?: Error } | undefined)?.err;
                recordProblem(level >= 50 ? 'error' : 'warn', [msg, err?.message].filter(Boolean).join(': ') || 'Unbekannter Fehler');
              }
              method.apply(this, args);
            },
          },
        }
      : false,
    bodyLimit: 2 * 1024 * 1024,
    trustProxy: true,
  });

  aiLog = (m) => app.log.info(m);
  if (ai.configurable) {
    const chain = ai.chain();
    app.log.info(chain.length ? `KI aktiv: ${chain.map((m) => `${PROVIDER_LABEL[m.id]} (${m.extractor.model})`).join(' → ')}` : 'KI aus (kein Schlüssel in Einstellungen oder .env)');
  }
  if (apnsProblem) app.log.warn(apnsProblem);
  else if (apns && opts.apnsSender === undefined) app.log.info('APNs eingerichtet: Push für die iPhone-App ist an.');

  app.decorateRequest('user', null);
  app.decorateRequest('tokenHash', null);
  await app.register(multipart, { limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 } });

  app.addHook('onRequest', async (req) => {
    if (!req.url.startsWith('/api/')) return;
    if (req.routeOptions.config?.public) return;
    authenticate(db, req);
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) {
      return reply.status(400).send({
        error: 'Ungültige Eingabe',
        issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.message });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.status(status).send({ error: (err as Error).message });
    req.log.error(err);
    if (!opts.logger) recordProblem('error', (err as Error).message ?? String(err));
    return reply.status(500).send({ error: 'Interner Serverfehler' });
  });

  app.get('/api/health', { config: { public: true } }, async () => ({ ok: true, version: VERSION }));

  /** Public: shown in the settings and on the login page, and used to notice an outdated web app. */
  app.get('/api/version', { config: { public: true } }, async () => ({
    version: VERSION,
    builtAt: BUILT_AT,
    schema: (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
  }));

  registerAuthRoutes(app, ctx);
  registerTripRoutes(app, ctx);
  registerCruiseRoutes(app, ctx);
  registerItemRoutes(app, ctx);
  registerAttachmentRoutes(app, ctx);
  registerDocumentRoutes(app, ctx);
  registerReviewRoutes(app, ctx);
  registerPushRoutes(app, ctx);
  registerCertificateRoutes(app, ctx);
  registerPlaceLookupRoutes(app, ctx);
  registerAiConfigRoutes(app, ctx);
  registerFlightStatusRoutes(app, ctx);
  registerTrainStatusRoutes(app, ctx);
  registerHomeAssistantRoutes(app, ctx);
  registerMailRoutes(app, ctx);
  registerLiveActivityRoutes(app, ctx);
  registerAiUsageRoutes(app, ctx);
  registerPackingRoutes(app, ctx);
  registerWeatherRoutes(app, ctx);
  registerExtraRoutes(app, ctx);
  registerEntryRoutes(app, ctx);
  registerDocSearchRoutes(app, ctx);
  registerOpsRoutes(app, ctx);

  // Web app (PWA) with SPA fallback.
  const webDir = config.webDir;
  if (webDir && fs.existsSync(path.join(webDir, 'index.html'))) {
    await app.register(fastifyStatic, { root: webDir, index: ['index.html'] });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.method !== 'GET') {
        return reply.status(404).send({ error: 'Nicht gefunden' });
      }
      return reply.type('text/html').sendFile('index.html');
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: 'Nicht gefunden' }));
  }

  const stopBackup = opts.backups ? startDailyBackup(db, config.dataDir, opts.backups, (m) => app.log.info(m), config.backupCopyDir ?? null, (m) => app.log.warn(m)) : () => {};
  let ticking = false;
  const reminderTimer = opts.scheduler
    ? setInterval(() => {
        if (ticking) return;
        ticking = true;
        runReminderTick({ db, config, sender, apns })
          .then(() => runLiveActivityTick({ db, apns, defaultTz: config.defaultTz }))
          .then(() => runAutoArchiveTick({ db, defaultTz: config.defaultTz }))
          // Automatic AI review before the trip (1.6.0): starts in the background, does not hold up the other reminders.
          .then(() => void runAutoReviewTick({ db, config, extractor: ai.current(), senders: { sender, apns }, log: (err) => app.log.warn({ err }, 'Automatische Reise-Prüfung fehlgeschlagen') }))
          .then(() => runDeadlineTick({ db, defaultTz: config.defaultTz, senders: { sender, apns } }))
          .then(() => runReadinessTick({ db, defaultTz: config.defaultTz, senders: { sender, apns }, aiReview: typeof ai.current()?.review === 'function' }))
          .then(() => runExpiryTick({ db, dataDir: config.dataDir, defaultTz: config.defaultTz, senders: { sender, apns } }))
          .then(() => runBackupCheck({ db, dataDir: config.dataDir, senders: { sender, apns } }))
          .catch((err) => app.log.warn({ err }, 'Erinnerungen fehlgeschlagen'))
          .finally(() => (ticking = false));
      }, 30_000)
    : null;
  reminderTimer?.unref();
  // Live flight status: checked every minute; each flight has its own next time, so most ticks ask nothing.
  let flightTicking = false;
  const flightLogged = new Map<string, number>();
  // The same warning at most once a day (e.g. monthly limit reached).
  const flightWarn = (m: string) => {
    if ((flightLogged.get(m) ?? 0) > Date.now() - 24 * 3_600_000) return;
    flightLogged.set(m, Date.now());
    app.log.warn(m);
  };
  const flightTimer = opts.scheduler
    ? setInterval(() => {
        if (flightTicking || !flight.client()) return;
        flightTicking = true;
        runFlightTick({ db, defaultTz: config.defaultTz, client: flight.client(), senders: { sender, apns }, monthlyLimit: flight.effective().monthlyLimit, log: flightWarn })
          .catch((err) => app.log.warn({ err }, 'Live-Flugstatus fehlgeschlagen'))
          .finally(() => (flightTicking = false));
      }, 60_000)
    : null;
  flightTimer?.unref();
  // Live train status (1.7.0): every minute, each train has its own next time.
  let trainTicking = false;
  const trainTimer = opts.scheduler
    ? setInterval(() => {
        if (trainTicking) return;
        trainTicking = true;
        runTrainTick({ db, defaultTz: config.defaultTz, senders: { sender, apns }, fetchFn: ctx.trainFetch })
          .then(() => runConnectionTick({ db, defaultTz: config.defaultTz, senders: { sender, apns }, fetchFn: ctx.trainFetch }))
          .then(() => runBufferTick({ db, defaultTz: config.defaultTz, senders: { sender, apns }, fetchFn: ctx.trainFetch }))
          .then(() => runClaimTick({ db, defaultTz: config.defaultTz, senders: { sender, apns }, fetchFn: ctx.trainFetch }))
          .catch((err) => app.log.warn({ err }, 'Live-Zugstatus fehlgeschlagen'))
          .finally(() => (trainTicking = false));
      }, 60_000)
    : null;
  trainTimer?.unref();
  // Home Assistant (1.7.0): state and heartbeat every 5 minutes; a failure is logged once per hour at most.
  let haLoggedAt = 0;
  const haTimer = opts.scheduler
    ? setInterval(() => {
        if (!readHaConfig(db).webhookUrl) return;
        void haOllama()
          .catch(() => 'down' as const)
          .then((o) => sendHaState(db, config.defaultTz, ctx.haFetch, o))
          .then((r) => {
            if (!r.ok && Date.now() - haLoggedAt > 3_600_000) {
              haLoggedAt = Date.now();
              app.log.warn(`Home Assistant: ${r.error}`);
            }
          })
          .catch(() => {});
      }, 300_000)
    : null;
  haTimer?.unref();
  // Content search (1.6.0): index new documents every 2 minutes, a few at a time.
  let indexing = false;
  const indexTimer = opts.scheduler
    ? setInterval(() => {
        if (indexing) return;
        indexing = true;
        indexDocuments(db, uploadDir, embedConfig(db, config, ctx.ollamaFetch), (m) => app.log.info(m))
          .catch((err) => app.log.warn({ err }, 'Suche: Indexieren fehlgeschlagen'))
          .finally(() => (indexing = false));
      }, 120_000)
    : null;
  indexTimer?.unref();
  // Booking mails: every 3 minutes.
  const mailTimer = opts.scheduler ? setInterval(() => void mail.poll(), 180_000) : null;
  mailTimer?.unref();
  if (flight.configurable && flight.client()) app.log.info('Live-Flugstatus eingerichtet (AeroDataBox).');
  app.addHook('onClose', async () => {
    if (reminderTimer) clearInterval(reminderTimer);
    if (flightTimer) clearInterval(flightTimer);
    if (trainTimer) clearInterval(trainTimer);
    if (haTimer) clearInterval(haTimer);
    if (mailTimer) clearInterval(mailTimer);
    if (indexTimer) clearInterval(indexTimer);
    await mailRunning?.catch(() => null);
    setUsageSink(null);
    stopBackup();
    apns?.close?.();
    db.close();
  });
  return app;
}
