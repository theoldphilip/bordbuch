import fs from 'node:fs';
import path from 'node:path';
import type { DB } from './db.ts';

/**
 * Writes a consistent copy of the database (VACUUM INTO) to <dataDir>/backups once a day
 * and keeps the newest `keep` copies. Safe to back up with Hyper Backup while the app runs.
 */
export function startDailyBackup(db: DB, dataDir: string, keep: number, log: (msg: string) => void, copyDir: string | null = null, warn: (msg: string) => void = log): () => void {
  const dir = path.join(dataDir, 'backups');
  fs.mkdirSync(dir, { recursive: true });

  const run = () => {
    try {
      const file = path.join(dir, `bordbuch-${new Date().toISOString().slice(0, 10)}.db`);
      if (!fs.existsSync(file)) {
        db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`);
        log(`Datenbank-Backup erstellt: ${file}`);
      }
      const old = fs
        .readdirSync(dir)
        .filter((f) => /^bordbuch-\d{4}-\d{2}-\d{2}\.db$/.test(f))
        .sort()
        .slice(0, -keep);
      for (const f of old) fs.rmSync(path.join(dir, f), { force: true });
    } catch (err) {
      warn(`Backup fehlgeschlagen: ${(err as Error).message}`);
    }
    if (copyDir) {
      const c = copyBackup(db, dataDir, copyDir, keep);
      if (!c.ok) warn(`Externe Sicherung fehlgeschlagen: ${c.message}`);
      else if (c.copied) log(`Externe Sicherung: ${c.file} nach ${copyDir}`);
    }
  };

  run();
  const timer = setInterval(run, 60 * 60 * 1000); // hourly check, at most one file per day
  timer.unref();
  return () => clearInterval(timer);
}

// ---------- second copy (1.6.0) ----------

export interface BackupCopy {
  dir: string;
  ok: boolean;
  at: string;
  /** Newest database copy in the second place. */
  file: string | null;
  /** Documents in the second place (copied once, never deleted there). */
  uploads: number;
  /** Something was copied in this run (for the log). */
  copied?: boolean;
  message: string;
}

const META_KEY = 'backup_copy';

export function readBackupCopy(db: DB): BackupCopy | null {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(META_KEY) as { value: string } | undefined;
  try {
    return row ? (JSON.parse(row.value) as BackupCopy) : null;
  } catch {
    return null;
  }
}

/**
 * Copies the newest daily backup to a second place (another disk or a share mounted into the container, BACKUP_COPY_DIR) and keeps
 * the newest `keep` copies there; documents are mirrored to <dir>/uploads (only new files). The result is stored for the status page.
 * The directory must exist: a missing mount must not silently fill the container's own disk.
 */
export function copyBackup(db: DB, dataDir: string, copyDir: string, keep: number, now = Date.now()): BackupCopy {
  const result: BackupCopy = { dir: copyDir, ok: false, at: new Date(now).toISOString(), file: null, uploads: 0, message: '' };
  try {
    if (!fs.existsSync(copyDir) || !fs.statSync(copyDir).isDirectory()) throw new Error(`Ordner ${copyDir} fehlt (Freigabe nicht eingebunden?)`);
    const src = path.join(dataDir, 'backups');
    const newest = fs.existsSync(src) ? fs.readdirSync(src).filter((f) => /^bordbuch-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().at(-1) : undefined;
    if (!newest) throw new Error('Noch kein Backup vorhanden.');
    const target = path.join(copyDir, newest);
    if (!fs.existsSync(target) || fs.statSync(target).size !== fs.statSync(path.join(src, newest)).size) {
      fs.copyFileSync(path.join(src, newest), `${target}.tmp`);
      fs.renameSync(`${target}.tmp`, target);
      result.copied = true;
    }
    for (const f of fs.readdirSync(copyDir).filter((x) => /^bordbuch-\d{4}-\d{2}-\d{2}\.db$/.test(x)).sort().slice(0, -keep)) {
      fs.rmSync(path.join(copyDir, f), { force: true });
    }
    const up = path.join(dataDir, 'uploads');
    const upCopy = path.join(copyDir, 'uploads');
    fs.mkdirSync(upCopy, { recursive: true });
    if (fs.existsSync(up)) {
      for (const f of fs.readdirSync(up, { withFileTypes: true })) {
        if (!f.isFile() || fs.existsSync(path.join(upCopy, f.name))) continue;
        fs.copyFileSync(path.join(up, f.name), path.join(upCopy, f.name));
        result.copied = true;
      }
    }
    result.uploads = fs.readdirSync(upCopy).length;
    result.file = newest;
    result.ok = true;
    result.message = 'ok';
  } catch (err) {
    result.message = (err as Error).message;
  }
  const { copied: _c, ...stored } = result;
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(META_KEY, JSON.stringify(stored));
  return result;
}
