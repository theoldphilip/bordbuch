/**
 * Operation for 1.0: system status for the admin, reminders before certificate / app profile expire, a nightly check
 * that the newest backup can be opened, and an export of all own trips as ZIP (JSON, printable review, documents).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import type { DB } from './db.ts';
import { computeCosts } from './costs.ts';
import { reportHtml, tripSpan } from './extras.ts';
import { loadTripDetail } from './model.ts';
import { deliverToUser, type Senders } from './push.ts';
import { toInstant } from './timeline.ts';

type Row = Record<string, any>;
const DAY = 86_400_000;

// ---------- recent problems (warnings and errors of the log) ----------

export interface Problem {
  at: string;
  level: 'warn' | 'error';
  message: string;
}
const problems: Problem[] = [];

/** Keeps the last 30 warnings/errors in memory for the status page. Messages are shortened; no request bodies. */
export function recordProblem(level: 'warn' | 'error', message: string, now = Date.now()): void {
  problems.unshift({ at: new Date(now).toISOString(), level, message: message.replace(/\s+/g, ' ').slice(0, 300) });
  problems.length = Math.min(problems.length, 30);
}
export const recentProblems = (): Problem[] => [...problems];
export const clearProblems = () => {
  problems.length = 0;
};

// ---------- expiries ----------

/** The ad-hoc profiles of the iPhone app (App, Widget, Share) end on this day unless the admin enters another date. */
export const DEFAULT_APP_PROFILE_EXPIRY = '2027-11-01';

export interface Expiry {
  kind: 'certificate' | 'appProfile';
  label: string;
  date: string | null;
  daysLeft: number | null;
  /** What to do before then */
  action: string;
}

export function readExpirySettings(db: DB): { appProfile: string | null } {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'expiries'").get() as Row | undefined;
  try {
    const v = row ? JSON.parse(row.value) : {};
    return { appProfile: v.appProfile === undefined ? DEFAULT_APP_PROFILE_EXPIRY : v.appProfile };
  } catch {
    return { appProfile: DEFAULT_APP_PROFILE_EXPIRY };
  }
}
export function writeExpirySettings(db: DB, v: { appProfile: string | null }): void {
  db.prepare("INSERT INTO meta (key, value) VALUES ('expiries', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(v));
}

function certificateEnd(dataDir: string): string | null {
  const file = path.join(dataDir, 'certificate.pem');
  if (!fs.existsSync(file)) return null;
  try {
    const block = fs.readFileSync(file, 'utf8').match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/)?.[0];
    return block ? new Date(new crypto.X509Certificate(block).validTo).toISOString().slice(0, 10) : null;
  } catch {
    return null;
  }
}

const daysUntil = (date: string | null, today: string) => (date ? Math.round((Date.parse(`${date}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / DAY) : null);

export function expiries(db: DB, dataDir: string, today: string): Expiry[] {
  const cert = certificateEnd(dataDir);
  const app = readExpirySettings(db).appProfile;
  return [
    { kind: 'certificate', label: 'HTTPS-Zertifikat „Bordbuch“', date: cert, daysLeft: daysUntil(cert, today), action: 'Neues Zertifikat erzeugen, in DSM zuweisen, in Reisebuch hochladen und auf jedem iPhone neu installieren (Doku: Betrieb → HTTPS).' },
    { kind: 'appProfile', label: 'Signatur der iPhone-App (Ad-hoc-Profil)', date: app, daysLeft: daysUntil(app, today), action: 'Den Mac die App neu signieren lassen (Auftrag „neu signieren“) und die neue IPA auf allen iPhones installieren. Danach das neue Ablaufdatum hier eintragen.' },
  ];
}

const todayIn = (tz: string, now = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));

/** 60, 14 and 1 day before an expiry, at 09:00: a message to every admin. Once per stage. */
export async function runExpiryTick({ db, dataDir, defaultTz, senders }: { db: DB; dataDir: string; defaultTz: string; senders: Senders }, now = Date.now()): Promise<number> {
  const today = todayIn(defaultTz, now);
  if (now < toInstant(`${today}T09:00`, defaultTz)) return 0;
  let sent = 0;
  const admins = db.prepare('SELECT id FROM users WHERE is_admin = 1').all() as Row[];
  for (const e of expiries(db, dataDir, today)) {
    if (e.daysLeft === null) continue;
    const stage = [60, 14, 1].find((d) => e.daysLeft! <= d && e.daysLeft! > (d === 60 ? 14 : d === 14 ? 1 : -1));
    if (!stage) continue;
    for (const { id } of admins) {
      const fresh = db.prepare('INSERT OR IGNORE INTO push_log (user_id, key, sent_at) VALUES (?, ?, ?)').run(id, `expiry:${e.kind}:${e.date}:${stage}`, new Date(now).toISOString());
      if (Number(fresh.changes) === 0) continue;
      await deliverToUser(db, senders, id, {
        title: `⏳ ${e.label} läuft ${e.daysLeft === 0 ? 'heute' : e.daysLeft === 1 ? 'morgen' : `in ${e.daysLeft} Tagen`} ab`,
        body: `Ablauf am ${e.date!.split('-').reverse().join('.')}. ${e.action}`,
        url: '/settings/status',
        tag: `expiry:${e.kind}`,
      });
      sent++;
    }
  }
  return sent;
}

// ---------- backup check ----------

export interface BackupCheck {
  at: string;
  file: string;
  ok: boolean;
  message: string;
  trips: number | null;
  size: number;
}

/** Opens a backup read-only and runs SQLite's quick check; counts the trips as a plausibility check. */
export function checkBackup(file: string, now = Date.now()): BackupCheck {
  const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
  let b: DatabaseSync | null = null;
  try {
    b = new DatabaseSync(file, { readOnly: true });
    const qc = (b.prepare('PRAGMA quick_check').get() as Row).quick_check;
    const trips = Number((b.prepare('SELECT COUNT(*) AS n FROM trips').get() as Row).n);
    const ok = qc === 'ok';
    return { at: new Date(now).toISOString(), file: path.basename(file), ok, message: ok ? `In Ordnung (${trips} Reisen).` : `Prüfung meldet: ${String(qc).slice(0, 200)}`, trips, size };
  } catch (err) {
    return { at: new Date(now).toISOString(), file: path.basename(file), ok: false, message: `Backup lässt sich nicht öffnen: ${(err as Error).message}`, trips: null, size };
  } finally {
    b?.close();
  }
}

export function readBackupCheck(db: DB): BackupCheck | null {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'backup_check'").get() as Row | undefined;
  try {
    return row ? JSON.parse(row.value) : null;
  } catch {
    return null;
  }
}
export function writeBackupCheck(db: DB, c: BackupCheck): void {
  db.prepare("INSERT INTO meta (key, value) VALUES ('backup_check', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(c));
}

export function latestBackup(dataDir: string): string | null {
  const dir = path.join(dataDir, 'backups');
  if (!fs.existsSync(dir)) return null;
  const f = fs.readdirSync(dir).filter((x) => /^bordbuch-\d{4}-\d{2}-\d{2}\.db$/.test(x)).sort().at(-1);
  return f ? path.join(dir, f) : null;
}

/** Checks the newest backup once a day; a failure goes to the admins (once per day). */
export async function runBackupCheck({ db, dataDir, senders }: { db: DB; dataDir: string; senders: Senders }, now = Date.now()): Promise<BackupCheck | null> {
  const file = latestBackup(dataDir);
  if (!file) return null;
  const last = readBackupCheck(db);
  if (last && last.file === path.basename(file) && last.at.slice(0, 10) === new Date(now).toISOString().slice(0, 10)) return last;
  const c = checkBackup(file, now);
  writeBackupCheck(db, c);
  if (!c.ok) {
    recordProblem('error', `Backup-Prüfung: ${c.message}`, now);
    for (const { id } of db.prepare('SELECT id FROM users WHERE is_admin = 1').all() as Row[]) {
      const fresh = db.prepare('INSERT OR IGNORE INTO push_log (user_id, key, sent_at) VALUES (?, ?, ?)').run(id, `backup:${c.file}`, new Date(now).toISOString());
      if (Number(fresh.changes)) await deliverToUser(db, senders, id, { title: '💾 Backup fehlerhaft', body: `${c.file}: ${c.message}`, url: '/settings/status', tag: 'backup' });
    }
  }
  return c;
}

// ---------- status ----------

function dirSize(dir: string): { files: number; bytes: number } {
  let files = 0;
  let bytes = 0;
  if (!fs.existsSync(dir)) return { files, bytes };
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    if (f.isFile()) {
      files++;
      bytes += fs.statSync(path.join(dir, f.name)).size;
    }
  }
  return { files, bytes };
}

export function storage(dataDir: string): Record<string, unknown> {
  const db = path.join(dataDir, 'bordbuch.db');
  let free: number | null = null;
  let total: number | null = null;
  try {
    const s = fs.statfsSync(dataDir);
    free = s.bavail * s.bsize;
    total = s.blocks * s.bsize;
  } catch {
    /* not available */
  }
  return { database: fs.existsSync(db) ? fs.statSync(db).size : 0, uploads: dirSize(path.join(dataDir, 'uploads')), backups: dirSize(path.join(dataDir, 'backups')), diskFree: free, diskTotal: total };
}

// ---------- export as ZIP ----------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A ZIP (stored, UTF-8 names) written as a stream: files one after another, then the central directory. */
export function zipStream(entries: AsyncIterable<{ name: string; data: Buffer }> | Iterable<{ name: string; data: Buffer }>): Readable {
  async function* gen() {
    const central: Buffer[] = [];
    let offset = 0;
    const d = new Date();
    const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
    const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    let count = 0;
    for await (const e of entries) {
      const name = Buffer.from(e.name, 'utf8');
      const crc = crc32(e.data);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(0x0800, 6); // UTF-8 names
      local.writeUInt16LE(0, 8); // stored
      local.writeUInt16LE(dosTime, 10);
      local.writeUInt16LE(dosDate, 12);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(e.data.length, 18);
      local.writeUInt32LE(e.data.length, 22);
      local.writeUInt16LE(name.length, 26);
      local.writeUInt16LE(0, 28);
      yield local;
      yield name;
      yield e.data;
      const cd = Buffer.alloc(46);
      cd.writeUInt32LE(0x02014b50, 0);
      cd.writeUInt16LE(20, 4);
      cd.writeUInt16LE(20, 6);
      cd.writeUInt16LE(0x0800, 8);
      cd.writeUInt16LE(0, 10);
      cd.writeUInt16LE(dosTime, 12);
      cd.writeUInt16LE(dosDate, 14);
      cd.writeUInt32LE(crc, 16);
      cd.writeUInt32LE(e.data.length, 20);
      cd.writeUInt32LE(e.data.length, 24);
      cd.writeUInt16LE(name.length, 28);
      cd.writeUInt32LE(offset, 42);
      central.push(cd, name);
      offset += 30 + name.length + e.data.length;
      count++;
    }
    const cdBuf = Buffer.concat(central);
    yield cdBuf;
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(count, 8);
    end.writeUInt16LE(count, 10);
    end.writeUInt32LE(cdBuf.length, 12);
    end.writeUInt32LE(offset, 16);
    yield end;
  }
  return Readable.from(gen());
}

const safeName = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80) || 'ohne Name';

/** All trips of a user (archive included): reisen.json, and per trip reise.json, rueckblick.html and the documents. */
export function* exportEntries(db: DB, userId: string, uploadDir: string, defaultTz: string): Generator<{ name: string; data: Buffer }> {
  const rows = db.prepare('SELECT t.id, m.role, m.archived_at FROM trips t JOIN trip_members m ON m.trip_id = t.id WHERE m.user_id = ?').all(userId) as Row[];
  const all: unknown[] = [];
  const used = new Set<string>();
  for (const r of rows) {
    const detail = loadTripDetail(db, r.id, r.role);
    const packing = db.prepare('SELECT text, category, checked FROM packing_items WHERE trip_id = ? ORDER BY category, sort').all(r.id);
    const costs = computeCosts(detail.items, detail.cruises);
    const full = { ...detail, archived: !!r.archived_at, packing, costs };
    all.push(full);
    const span = tripSpan(db, r.id);
    let folder = safeName(`${span.start ?? 'ohne Datum'} ${detail.trip.title}`);
    while (used.has(folder)) folder += '_';
    used.add(folder);
    yield { name: `${folder}/reise.json`, data: Buffer.from(JSON.stringify(full, null, 2)) };
    yield { name: `${folder}/rueckblick.html`, data: Buffer.from(reportHtml(db, r.id, defaultTz)) };
    const names = new Set<string>();
    for (const a of db.prepare('SELECT * FROM attachments WHERE trip_id = ? ORDER BY created_at').all(r.id) as Row[]) {
      const file = path.join(uploadDir, a.stored_name);
      if (!fs.existsSync(file)) continue;
      let n = safeName(a.filename);
      while (names.has(n)) n = `_${n}`;
      names.add(n);
      yield { name: `${folder}/dokumente/${n}`, data: fs.readFileSync(file) };
    }
  }
  yield { name: 'reisen.json', data: Buffer.from(JSON.stringify({ exportedAt: new Date().toISOString(), trips: all }, null, 2)) };
  yield {
    name: 'LIESMICH.txt',
    data: Buffer.from(
      'Export aus Reisebuch\n\nJe Reise ein Ordner mit reise.json (alle Daten), rueckblick.html (im Browser öffnen und drucken) und den Dokumenten.\nreisen.json enthält alle Reisen in einer Datei. Zugangsdaten und Schlüssel sind nicht enthalten.\n',
    ),
  };
}
