/**
 * Mail inbox: booking mails forwarded to an own mailbox are fetched by IMAP, read by the AI and assigned to the trip
 * whose dates fit; if that is not clear they wait in the user's inbox. Only mails from addresses a family member
 * entered in their settings are read (protection against spam and smuggled-in content); others are left unread.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import type { DB } from './db.ts';
import { classifyFile, MAX_TEXT_CHARS } from './ai/files.ts';
import { describeAiError } from './ai/anthropic.ts';
import { normalizeExtraction } from './ai/normalize.ts';
import type { Extractor, NormalizedExtraction } from './ai/types.ts';
import { tripSpan } from './extras.ts';
import { loadTrip, touchTrip } from './model.ts';
import { deliverToUser, type Senders } from './push.ts';
import { autoMessage, tryAutoApply } from './apply.ts';
import { readSettings } from './settings.ts';
import { newId, nowIso } from './util.ts';

type Row = Record<string, any>;
const DAY = 86_400_000;

// ---------- configuration ----------

export interface MailConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  password: string;
  folder: string;
}

export function readMailConfig(db: DB): Partial<MailConfig> {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'mail_config'").get() as Row | undefined;
  try {
    return row ? JSON.parse(row.value) : {};
  } catch {
    return {};
  }
}
export function writeMailConfig(db: DB, c: Partial<MailConfig> | null): void {
  if (!c) db.prepare("DELETE FROM meta WHERE key = 'mail_config'").run();
  else db.prepare("INSERT INTO meta (key, value) VALUES ('mail_config', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(c));
}
export const completeConfig = (c: Partial<MailConfig>): MailConfig | null =>
  c.host && c.user && c.password ? { host: c.host, port: c.port ?? 993, secure: c.secure ?? true, user: c.user, password: c.password, folder: c.folder || 'INBOX' } : null;

// ---------- mailbox access (interface, so tests need no IMAP server) ----------

export interface RawMail {
  uid: number;
  source: Buffer;
}
export interface MailSource {
  /** Unread mails of the folder, oldest first (at most `limit`). */
  fetchUnread(limit: number): Promise<RawMail[]>;
  /** Mark as read and move to the folder "Reisebuch" (created if missing); fall back to just "read". */
  done(uid: number): Promise<void>;
  /** Mark as read without moving (unknown sender: stays visible in the mailbox). */
  skip(uid: number): Promise<void>;
  close(): Promise<void>;
}
export type MailSourceFactory = (c: MailConfig) => Promise<MailSource>;

export const imapSource: MailSourceFactory = async (c) => {
  const client = new ImapFlow({ host: c.host, port: c.port, secure: c.secure, auth: { user: c.user, pass: c.password }, logger: false, socketTimeout: 60_000 });
  await client.connect();
  const lock = await client.getMailboxLock(c.folder);
  let doneFolder: string | null = null;
  return {
    async fetchUnread(limit) {
      const uids = ((await client.search({ seen: false }, { uid: true })) || []).slice(0, limit);
      const out: RawMail[] = [];
      for (const uid of uids) {
        const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
        if (msg && msg.source) out.push({ uid, source: msg.source });
      }
      return out;
    },
    async done(uid) {
      await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
      try {
        if (!doneFolder) {
          doneFolder = 'Reisebuch';
          try {
            await client.mailboxCreate(doneFolder);
          } catch {
            /* exists */
          }
        }
        await client.messageMove(String(uid), doneFolder, { uid: true });
      } catch {
        /* moving is a nicety */
      }
    },
    async skip(uid) {
      await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
    },
    async close() {
      lock.release();
      await client.logout().catch(() => {});
    },
  };
};

// ---------- parsing ----------

export interface ParsedMail {
  from: string[];
  subject: string;
  date: string;
  /** Text for the AI: header lines and body (HTML reduced to text). */
  text: string;
  attachments: { filename: string; mime: string; data: Buffer }[];
}

const htmlToText = (html: string) =>
  html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim();

type Attachment = ParsedMail['attachments'][number];

const isMessage = (mime: string, filename: string) => /^message\/rfc822$/i.test(mime) || /\.eml$/i.test(filename);

/**
 * Body text and readable attachments of one mail. A mail forwarded "as attachment" (message/rfc822, .eml) is opened:
 * its sender, subject, text and attachments count as part of this mail (up to 3 levels deep).
 */
async function readParts(source: Buffer, depth: number): Promise<{ m: Awaited<ReturnType<typeof simpleParser>>; body: string; attachments: Attachment[] }> {
  const m = await simpleParser(source);
  let body = (m.text && m.text.trim()) || (typeof m.html === 'string' ? htmlToText(m.html) : '');
  const attachments: Attachment[] = [];
  for (const a of m.attachments ?? []) {
    const filename = (a.filename ?? 'Anhang').slice(0, 200);
    const mime = a.contentType || 'application/octet-stream';
    if (isMessage(mime, filename) && depth < 3) {
      const inner = await readParts(a.content as Buffer, depth + 1);
      const from = (Array.isArray(inner.m.from) ? inner.m.from : inner.m.from ? [inner.m.from] : []).map((f) => f.text).join(', ');
      body += `\n\n----- Weitergeleitete Nachricht -----\nVon: ${from}\nBetreff: ${inner.m.subject ?? ''}\nDatum: ${inner.m.date?.toISOString().slice(0, 10) ?? ''}\n\n${inner.body}`;
      attachments.push(...inner.attachments);
      continue;
    }
    if (a.contentDisposition === 'inline' && !/pdf/i.test(mime)) continue;
    const kind = classifyFile(mime, filename);
    if (kind && kind !== 'text') attachments.push({ filename, mime, data: a.content as Buffer });
  }
  return { m, body, attachments };
}

export async function parseMail(source: Buffer): Promise<ParsedMail> {
  const { m, body, attachments } = await readParts(source, 0);
  const from = (Array.isArray(m.from) ? m.from : m.from ? [m.from] : []).flatMap((a) => a.value.map((v: { address?: string }) => (v.address ?? '').toLowerCase())).filter(Boolean);
  const subject = (m.subject ?? '(ohne Betreff)').slice(0, 200);
  const date = (m.date ?? new Date()).toISOString();
  return {
    from,
    subject,
    date,
    text: `Betreff: ${subject}\nDatum: ${date.slice(0, 10)}\n\n${body}`.slice(0, MAX_TEXT_CHARS),
    attachments,
  };
}

/** Which user forwarded the mail: the first sender address that a member entered in their settings. */
export function senderUser(db: DB, from: string[]): string | null {
  const users = db.prepare('SELECT id, settings FROM users').all() as Row[];
  for (const address of from) {
    for (const u of users) {
      try {
        if ((JSON.parse(u.settings || '{}').mailAddresses ?? []).includes(address)) return u.id;
      } catch {
        /* broken settings */
      }
    }
  }
  return null;
}

// ---------- assignment ----------

const datesOf = (a: NormalizedExtraction): string[] =>
  [
    ...a.items.flatMap((i) => [i.startLocal, i.endLocal].filter((x): x is string => !!x).map((x) => x.slice(0, 10))),
    ...(a.cruise?.days ?? []).map((d) => d.date),
  ].filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));

/** Trips of the user (editor or owner, not archived) whose dates fit the booking (±2 days); a matching ship decides between several. */
export function candidateTrips(db: DB, userId: string, a: NormalizedExtraction): { id: string; title: string }[] {
  const dates = datesOf(a).sort();
  const rows = db.prepare("SELECT t.id, t.title FROM trips t JOIN trip_members m ON m.trip_id = t.id WHERE m.user_id = ? AND m.role IN ('owner','editor') AND m.archived_at IS NULL").all(userId) as Row[];
  if (!dates.length) return [];
  const first = Date.parse(`${dates[0]}T12:00:00Z`);
  const last = Date.parse(`${dates.at(-1)}T12:00:00Z`);
  const fit = rows.filter((r) => {
    const s = tripSpan(db, r.id);
    if (!s.start) return false;
    const from = Date.parse(`${s.start}T12:00:00Z`) - 2 * DAY;
    const to = Date.parse(`${s.end ?? s.start}T12:00:00Z`) + 2 * DAY;
    return last >= from && first <= to;
  });
  if (fit.length > 1 && a.cruise?.shipName) {
    const ship = a.cruise.shipName.toLowerCase();
    const byShip = fit.filter((r) => (db.prepare('SELECT ship_name FROM cruises WHERE trip_id = ?').all(r.id) as Row[]).some((c) => String(c.ship_name).toLowerCase() === ship));
    if (byShip.length === 1) return byShip.map((r) => ({ id: r.id, title: r.title }));
  }
  return fit.map((r) => ({ id: r.id, title: r.title }));
}

/** Moves the files of an inbox mail into a trip as one document group (first file leads and carries the analysis). Returns the lead id. */
export function assignToTrip(db: DB, mailId: string, tripId: string): string {
  const row = db.prepare('SELECT * FROM mail_inbox WHERE id = ?').get(mailId) as Row;
  const files = JSON.parse(row.files) as { storedName: string; filename: string; mime: string; size: number }[];
  const lead = files[0]!.storedName;
  const now = nowIso();
  files.forEach((f, n) => {
    const analysis = n === 0 ? row.analysis : JSON.stringify({ groupLead: lead });
    const status = n === 0 ? (row.analysis ? 'done' : row.status === 'failed' ? 'failed' : null) : 'grouped';
    db.prepare(
      `INSERT INTO attachments (id, trip_id, item_id, filename, mime, size, stored_name, uploaded_by, created_at, analysis, analysis_status, analysis_error)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(f.storedName, tripId, f.filename, f.mime, f.size, f.storedName, row.user_id, now, analysis, status, n === 0 ? row.error : null);
  });
  db.prepare("UPDATE mail_inbox SET status = 'assigned', trip_id = ? WHERE id = ?").run(tripId, mailId);
  touchTrip(db, tripId);
  return lead;
}

// ---------- reading one incoming booking (mail or shared from the iPhone) ----------

export interface StoredFile {
  storedName: string;
  filename: string;
  mime: string;
  size: number;
}
export type IncomingSource = 'mail' | 'share';

/** Records an incoming booking (files already in uploadDir) as "pending" in the user's inbox. */
export function createIncoming(db: DB, v: { userId: string; subject: string; receivedAt: string; files: StoredFile[]; source: IncomingSource }): string {
  const id = newId();
  db.prepare("INSERT INTO mail_inbox (id, user_id, subject, received_at, files, status, created_at, source) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)").run(
    id, v.userId, v.subject.slice(0, 200), v.receivedAt, JSON.stringify(v.files), nowIso(), v.source,
  );
  return id;
}

const TEXTS: Record<IncomingSource, { done: string; inbox: string }> = {
  mail: { done: '📧 Buchungsmail gelesen', inbox: '📥 Buchungsmail im Posteingang' },
  share: { done: '📄 Dokument gelesen', inbox: '📥 Dokument im Posteingang' },
};

/**
 * Reads a pending inbox entry with the AI (no trip context), then puts it into the one trip whose dates fit or leaves
 * it in the inbox, and tells the user. Never throws.
 */
export async function processIncoming(
  { db, uploadDir, defaultTz, extractor, senders }: { db: DB; uploadDir: string; defaultTz: string; extractor: Extractor | null; senders: Senders },
  id: string,
): Promise<'assigned' | 'inbox'> {
  const row = db.prepare('SELECT * FROM mail_inbox WHERE id = ?').get(id) as Row;
  const files = JSON.parse(row.files) as StoredFile[];
  const userId = row.user_id as string;
  const texts = TEXTS[(row.source as IncomingSource) ?? 'mail'] ?? TEXTS.mail;
  let analysis: NormalizedExtraction | null = null;
  if (extractor) {
    try {
      const context = { today: new Date().toISOString().slice(0, 10), defaultTz, tripTitle: '(noch keiner Reise zugeordnet)', cruiseDays: [], ships: [] };
      const ai = await extractor.extract({ files: files.map((f) => ({ data: fs.readFileSync(path.join(uploadDir, f.storedName)), mime: f.mime, filename: f.filename })), context });
      analysis = normalizeExtraction(ai, context, extractor.model);
      db.prepare("UPDATE mail_inbox SET analysis = ?, status = 'analyzed' WHERE id = ?").run(JSON.stringify(analysis), id);
    } catch (err) {
      db.prepare("UPDATE mail_inbox SET status = 'failed', error = ? WHERE id = ?").run(describeAiError(err).slice(0, 300), id);
    }
  } else {
    db.prepare("UPDATE mail_inbox SET status = 'stored' WHERE id = ?").run(id);
  }
  // Deleted while the AI was reading: nothing more to do.
  if (!db.prepare('SELECT 1 FROM mail_inbox WHERE id = ?').get(id)) return 'inbox';

  const candidates = analysis ? candidateTrips(db, userId, analysis) : [];
  const notify = readSettings(db, userId).notifications.enabled;
  const send = (m: Parameters<typeof deliverToUser>[3]) => (notify ? deliverToUser(db, senders, userId, m).catch(() => {}) : Promise.resolve());
  if (candidates.length === 1) {
    const lead = assignToTrip(db, id, candidates[0]!.id);
    // 1.5.0: applied without review when safe and switched on; the notification says so (undo in the app).
    const auto = readSettings(db, userId).autoApply ? tryAutoApply(db, lead, userId) : null;
    if (auto) {
      const m = autoMessage(row.subject, auto.titles);
      await send({ title: `${m.title} · ${loadTrip(db, candidates[0]!.id).title}`, body: m.body, url: `/trips/${candidates[0]!.id}`, tag: `mail:${id}`, documentId: lead });
      return 'assigned';
    }
    const n = analysis!.items.length + (analysis!.cruise ? 1 : 0);
    await send({ title: `${texts.done}: ${loadTrip(db, candidates[0]!.id).title}`, body: `${row.subject}: ${n} ${n === 1 ? 'Vorschlag' : 'Vorschläge'} zum Prüfen.`, url: `/trips/${candidates[0]!.id}`, tag: `mail:${id}`, documentId: lead });
    return 'assigned';
  }
  await send({ title: texts.inbox, body: `${row.subject}: ${candidates.length > 1 ? 'passt zu mehreren Reisen' : analysis ? 'keine passende Reise gefunden' : 'bitte Reise wählen'}.`, url: '/', tag: `mail:${id}` });
  return 'inbox';
}

// ---------- one pass ----------

export interface MailTickResult {
  read: number;
  unknownSender: number;
  assigned: number;
  inbox: number;
}

/**
 * Fetches unread mails (at most 10 per pass), reads them and assigns or files them. Unknown senders are only marked
 * as read. Never throws for a single mail; a broken mailbox connection throws (shown in the status).
 */
export async function runMailTick(
  { db, uploadDir, defaultTz, extractor, senders, source, maxBytes }: { db: DB; uploadDir: string; defaultTz: string; extractor: Extractor | null; senders: Senders; source: MailSource; maxBytes: number },
): Promise<MailTickResult> {
  const result: MailTickResult = { read: 0, unknownSender: 0, assigned: 0, inbox: 0 };
  try {
    for (const raw of await source.fetchUnread(10)) {
      const mail = await parseMail(raw.source);
      const userId = senderUser(db, mail.from);
      if (!userId) {
        result.unknownSender++;
        await source.skip(raw.uid);
        continue;
      }
      result.read++;
      // Files: the mail text first (it leads the group), then PDFs and pictures from the mail.
      const files: StoredFile[] = [];
      const store = (filename: string, mime: string, data: Buffer) => {
        if (data.length > maxBytes) return;
        const id = newId();
        fs.writeFileSync(path.join(uploadDir, id), data);
        files.push({ storedName: id, filename, mime, size: data.length });
      };
      store(`${mail.subject.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80) || 'Mail'}.txt`, 'text/plain', Buffer.from(mail.text, 'utf8'));
      for (const a of mail.attachments) store(a.filename, a.mime, a.data);
      const id = createIncoming(db, { userId, subject: mail.subject, receivedAt: mail.date, files, source: 'mail' });
      const outcome = await processIncoming({ db, uploadDir, defaultTz, extractor, senders }, id);
      await source.done(raw.uid);
      if (outcome === 'assigned') result.assigned++;
      else result.inbox++;
    }
  } finally {
    await source.close().catch(() => {});
  }
  return result;
}

export function readMailStatus(db: DB): { lastPoll: string | null; lastError: string | null; lastResult: MailTickResult | null } {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'mail_status'").get() as Row | undefined;
  try {
    return row ? JSON.parse(row.value) : { lastPoll: null, lastError: null, lastResult: null };
  } catch {
    return { lastPoll: null, lastError: null, lastResult: null };
  }
}
export function writeMailStatus(db: DB, v: { lastPoll: string | null; lastError: string | null; lastResult: MailTickResult | null }): void {
  db.prepare("INSERT INTO meta (key, value) VALUES ('mail_status', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(v));
}

/** Stored settings win; otherwise MAIL_IMAP_* from the environment. The visible address defaults to the login if it is one. */
export function effectiveMail(db: DB, env: NodeJS.ProcessEnv = process.env): { config: MailConfig | null; address: string | null; fromEnv: boolean } {
  const stored = readMailConfig(db) as Partial<MailConfig> & { address?: string | null };
  const fromStored = completeConfig(stored);
  if (fromStored) return { config: fromStored, address: stored.address || (fromStored.user.includes('@') ? fromStored.user : null), fromEnv: false };
  const e = completeConfig({
    host: env.MAIL_IMAP_HOST?.trim(),
    port: env.MAIL_IMAP_PORT ? Number(env.MAIL_IMAP_PORT) : undefined,
    secure: env.MAIL_IMAP_SECURE ? env.MAIL_IMAP_SECURE !== 'false' : undefined,
    user: env.MAIL_IMAP_USER?.trim(),
    password: env.MAIL_IMAP_PASSWORD,
    folder: env.MAIL_IMAP_FOLDER?.trim(),
  });
  const address = env.MAIL_ADDRESS?.trim() || (e?.user.includes('@') ? e.user : null);
  return { config: e, address: e ? address : null, fromEnv: !!e };
}
