import { DatabaseSync } from 'node:sqlite';

export type DB = DatabaseSync;

const migrations: string[] = [
  `
  CREATE TABLE users (
    id            TEXT PRIMARY KEY,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name  TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    is_admin      INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL
  );

  CREATE TABLE tokens (
    token_hash   TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_name  TEXT,
    created_at   TEXT NOT NULL,
    last_used_at TEXT NOT NULL
  );

  CREATE TABLE trips (
    id         TEXT PRIMARY KEY,
    title      TEXT NOT NULL,
    start_date TEXT,
    end_date   TEXT,
    notes      TEXT,
    color      TEXT,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE trip_members (
    trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role    TEXT NOT NULL CHECK (role IN ('owner','editor','viewer')),
    PRIMARY KEY (trip_id, user_id)
  );

  CREATE TABLE cruises (
    id          TEXT PRIMARY KEY,
    trip_id     TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    ship_name   TEXT NOT NULL,
    cruise_line TEXT,
    cabin       TEXT,
    booking_ref TEXT,
    notes       TEXT,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  );

  CREATE TABLE cruise_days (
    id         TEXT PRIMARY KEY,
    cruise_id  TEXT NOT NULL REFERENCES cruises(id) ON DELETE CASCADE,
    date       TEXT NOT NULL,
    kind       TEXT NOT NULL CHECK (kind IN ('embarkation','port','sea','disembarkation')),
    port_name  TEXT,
    country    TEXT,
    timezone   TEXT,
    arrival    TEXT,
    departure  TEXT,
    all_aboard TEXT,
    tender     INTEGER NOT NULL DEFAULT 0,
    notes      TEXT
  );
  CREATE INDEX cruise_days_cruise ON cruise_days(cruise_id, date);

  CREATE TABLE items (
    id            TEXT PRIMARY KEY,
    trip_id       TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    type          TEXT NOT NULL,
    title         TEXT NOT NULL,
    start_local   TEXT NOT NULL,
    start_tz      TEXT,
    end_local     TEXT,
    end_tz        TEXT,
    location      TEXT,
    confirmation  TEXT,
    provider      TEXT,
    cost          REAL,
    currency      TEXT,
    notes         TEXT,
    details       TEXT NOT NULL DEFAULT '{}',
    cruise_day_id TEXT REFERENCES cruise_days(id) ON DELETE SET NULL,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
  );
  CREATE INDEX items_trip ON items(trip_id, start_local);

  CREATE TABLE attachments (
    id          TEXT PRIMARY KEY,
    trip_id     TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    item_id     TEXT REFERENCES items(id) ON DELETE CASCADE,
    filename    TEXT NOT NULL,
    mime        TEXT NOT NULL,
    size        INTEGER NOT NULL,
    stored_name TEXT NOT NULL,
    uploaded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at  TEXT NOT NULL
  );
  CREATE INDEX attachments_trip ON attachments(trip_id);
  `,
  `
  ALTER TABLE attachments ADD COLUMN analysis TEXT;
  ALTER TABLE attachments ADD COLUMN analysis_status TEXT;
  ALTER TABLE attachments ADD COLUMN analysis_error TEXT;
  `,
  `
  ALTER TABLE items ADD COLUMN infos TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE cruise_days ADD COLUMN infos TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE cruises ADD COLUMN infos TEXT NOT NULL DEFAULT '[]';
  `,
  `
  ALTER TABLE users ADD COLUMN settings TEXT NOT NULL DEFAULT '{}';
  `,
  `
  CREATE TABLE meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE push_subscriptions (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint     TEXT NOT NULL UNIQUE,
    p256dh       TEXT NOT NULL,
    auth         TEXT NOT NULL,
    device_name  TEXT,
    created_at   TEXT NOT NULL
  );
  CREATE INDEX push_subscriptions_user ON push_subscriptions(user_id);

  -- Which reminder was already sent to whom, so a reminder never fires twice.
  CREATE TABLE push_log (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key     TEXT NOT NULL,
    sent_at TEXT NOT NULL,
    PRIMARY KEY (user_id, key)
  );
  `,
  `
  -- Result of the AI review of a whole trip (one per trip, replaced by every run).
  CREATE TABLE trip_reviews (
    trip_id TEXT PRIMARY KEY REFERENCES trips(id) ON DELETE CASCADE,
    data    TEXT NOT NULL
  );
  `,
  `
  -- Kind of trip: cruise (default, so existing trips behave as before), city (city trip / holiday), roundtrip.
  ALTER TABLE trips ADD COLUMN kind TEXT NOT NULL DEFAULT 'cruise' CHECK (kind IN ('cruise', 'city', 'roundtrip'));
  `,
  `
  -- Acknowledged ("quittiert") hints of the buffer check, shared by everyone on the trip. The key is a hash of what the
  -- hint says, so a hint that changes (other times, other entry) comes back on its own.
  CREATE TABLE warning_acks (
    trip_id  TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    key      TEXT NOT NULL,
    user_id  TEXT REFERENCES users(id) ON DELETE SET NULL,
    acked_at TEXT NOT NULL,
    PRIMARY KEY (trip_id, key)
  );
  `,
  `
  -- Cost overview: the cruise gets its own price, and entries and cruises a payment state
  -- (open / deposit / paid, NULL = not stated), the deposit paid so far and when the rest is due.
  ALTER TABLE cruises ADD COLUMN cost REAL;
  ALTER TABLE cruises ADD COLUMN currency TEXT;
  ALTER TABLE cruises ADD COLUMN payment_status TEXT CHECK (payment_status IN ('open', 'deposit', 'paid'));
  ALTER TABLE cruises ADD COLUMN paid_amount REAL;
  ALTER TABLE cruises ADD COLUMN due_date TEXT;
  ALTER TABLE items ADD COLUMN payment_status TEXT CHECK (payment_status IN ('open', 'deposit', 'paid'));
  ALTER TABLE items ADD COLUMN paid_amount REAL;
  ALTER TABLE items ADD COLUMN due_date TEXT;
  `,
  `
  -- iPhones with the native app (Apple Push Notification service). One row per device token; a token belongs to one user.
  CREATE TABLE apns_devices (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token       TEXT NOT NULL UNIQUE,
    device_name TEXT,
    created_at  TEXT NOT NULL
  );
  CREATE INDEX apns_devices_user ON apns_devices(user_id);
  `,
  `
  -- Live flight status from a flight data service, one row per flight entry. Planned times stay in items;
  -- this is what the airport reports right now (revised times, gate, belt, status).
  CREATE TABLE flight_status (
    item_id       TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
    data          TEXT,
    checked_at    TEXT,
    next_check_at INTEGER NOT NULL DEFAULT 0,
    error         TEXT
  );
  `,
  `
  -- Live Activities on the iPhone lock screen. kind 'start' = push-to-start token of a device (no trip);
  -- kind 'update' = token of one running activity for one trip. last_state avoids sending the same content again.
  CREATE TABLE live_activities (
    token      TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL CHECK (kind IN ('start','update')),
    trip_id    TEXT REFERENCES trips(id) ON DELETE CASCADE,
    last_state TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX live_activities_user ON live_activities(user_id, kind);
  `,
  `
  -- Packing list of a trip, shared by all members. assignee = whose item it is (NULL = everybody).
  CREATE TABLE packing_items (
    id          TEXT PRIMARY KEY,
    trip_id     TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    text        TEXT NOT NULL,
    category    TEXT NOT NULL DEFAULT 'Sonstiges',
    assignee    TEXT REFERENCES users(id) ON DELETE SET NULL,
    checked     INTEGER NOT NULL DEFAULT 0,
    checked_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
    checked_at  TEXT,
    sort        INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL
  );
  CREATE INDEX packing_trip ON packing_items(trip_id, category, sort);

  -- Tokens and web searches of the AI per month, provider and model, to estimate the cost.
  CREATE TABLE ai_usage (
    month    TEXT NOT NULL,
    provider TEXT NOT NULL,
    model    TEXT NOT NULL,
    input    INTEGER NOT NULL DEFAULT 0,
    output   INTEGER NOT NULL DEFAULT 0,
    searches INTEGER NOT NULL DEFAULT 0,
    calls    INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (month, provider, model)
  );
  `,
  `
  -- Archive per member: an archived trip is hidden from this person's list, widget and reminders; the others still see it.
  ALTER TABLE trip_members ADD COLUMN archived_at TEXT;
  `,
  `
  -- Ship's time: minutes the clock on board differs from local time in port (on board = local + offset). NULL = same.
  ALTER TABLE cruise_days ADD COLUMN ship_offset INTEGER;
  `,
  `
  -- Booking mails read from the own mailbox. A row waits here until it is assigned to a trip (then its files become
  -- attachments of that trip) or dismissed. files = [{storedName, filename, mime, size}].
  CREATE TABLE mail_inbox (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    subject     TEXT NOT NULL,
    received_at TEXT NOT NULL,
    files       TEXT NOT NULL,
    status      TEXT NOT NULL,
    analysis    TEXT,
    error       TEXT,
    trip_id     TEXT REFERENCES trips(id) ON DELETE SET NULL,
    created_at  TEXT NOT NULL
  );
  CREATE INDEX mail_inbox_user ON mail_inbox(user_id, status);
  `,
  `
  ALTER TABLE mail_inbox ADD COLUMN source TEXT NOT NULL DEFAULT 'mail';
  `,
  `
  ALTER TABLE trip_members ADD COLUMN auto_archived_at TEXT;
  `,
  // 1.5.0: a document can belong to several entries (attachments.item_id stays the main one), and proposals applied
  // automatically remember what they created for undo.
  `
  CREATE TABLE attachment_items (
    attachment_id TEXT NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
    item_id       TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    PRIMARY KEY (attachment_id, item_id)
  );
  CREATE INDEX attachment_items_item ON attachment_items(item_id);
  ALTER TABLE attachments ADD COLUMN auto_applied TEXT;
  `,
  // 1.6.0: receipts (purpose 'receipt'), search in document content (text pieces with optional embedding),
  // entry requirements per trip and nationality (AI with web search, stored like the trip review).
  `
  ALTER TABLE attachments ADD COLUMN purpose TEXT;
  CREATE TABLE doc_index (
    attachment_id TEXT PRIMARY KEY REFERENCES attachments(id) ON DELETE CASCADE,
    status        TEXT NOT NULL,
    model         TEXT,
    indexed_at    TEXT NOT NULL
  );
  CREATE TABLE doc_chunks (
    attachment_id TEXT NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
    idx           INTEGER NOT NULL,
    text          TEXT NOT NULL,
    embedding     BLOB,
    PRIMARY KEY (attachment_id, idx)
  );
  CREATE TABLE entry_checks (
    trip_id     TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    nationality TEXT NOT NULL,
    data        TEXT NOT NULL,
    PRIMARY KEY (trip_id, nationality)
  );
  `,
  // 21: live train status (Deutsche Bahn / SBB), like flight_status
  `
  CREATE TABLE train_status (
    item_id       TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
    data          TEXT,
    checked_at    TEXT,
    next_check_at INTEGER NOT NULL DEFAULT 0,
    error         TEXT
  );
  `,
  // 22: transfers between two trains (1.9.0): live arrival of the first against departure of the next
  `
  CREATE TABLE train_connections (
    item_id       TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
    next_item_id  TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    data          TEXT,
    checked_at    TEXT,
    next_check_at INTEGER NOT NULL DEFAULT 0,
    error         TEXT
  );
  `,
  // 23: live buffer of a journey (1.11.0): arrival of a train or flight against the next flight, train, ferry or the ship;
  // and compensation claims after late arrivals (status: watch = still under way, none, open, done, dismissed)
  `
  CREATE TABLE live_buffers (
    item_id       TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
    target_id     TEXT NOT NULL,
    data          TEXT NOT NULL,
    next_check_at INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE claims (
    item_id       TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
    status        TEXT NOT NULL,
    data          TEXT NOT NULL,
    next_check_at INTEGER NOT NULL DEFAULT 0
  );
  `,
];

export function openDb(file: string): DB {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const { user_version } = db.prepare('PRAGMA user_version').get() as { user_version: number };
  for (let v = user_version; v < migrations.length; v++) {
    tx(db, () => {
      db.exec(migrations[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
  return db;
}

export function tx<T>(db: DB, fn: () => T): T {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
