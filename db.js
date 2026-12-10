'use strict';

/**
 * Database layer.
 *
 * We use Node's built-in SQLite driver (`node:sqlite`, available since Node
 * 22.5) instead of a third-party driver such as better-sqlite3. That means the
 * project has **zero native dependencies** — `npm install` never needs a C++
 * toolchain, which makes the app trivially portable.
 *
 * The module exposes a tiny helper API (`run`, `get`, `all`, `tx`) that always
 * returns plain JS objects, so callers never have to think about driver quirks.
 */

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT_DIR = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_FILE = process.env.DATABASE_FILE
  ? path.resolve(ROOT_DIR, process.env.DATABASE_FILE)
  : path.join(DATA_DIR, 'app.db');

const raw = new DatabaseSync(DB_FILE);
raw.exec('PRAGMA journal_mode = WAL;');
raw.exec('PRAGMA foreign_keys = ON;');

/**
 * Timestamps are stored as ISO-8601 UTC strings (`2026-12-09T04:12:33.123Z`)
 * rather than SQLite's `datetime('now')` format, because the latter is parsed
 * as *local* time by JavaScript and would silently shift every displayed date.
 */
const NOW_UTC = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS organizations (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (${NOW_UTC})
);

CREATE TABLE IF NOT EXISTS events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id       INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  slug         TEXT NOT NULL UNIQUE,
  summary      TEXT,
  description  TEXT,
  banner_url   TEXT,
  venue        TEXT,
  start_at     TEXT,
  end_at       TEXT,
  timezone     TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  capacity     INTEGER,
  status       TEXT NOT NULL DEFAULT 'draft',
  allow_waitlist INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT NOT NULL DEFAULT (${NOW_UTC}),
  updated_at   TEXT NOT NULL DEFAULT (${NOW_UTC})
);
CREATE INDEX IF NOT EXISTS idx_events_org     ON events(org_id);
CREATE INDEX IF NOT EXISTS idx_events_status  ON events(status);

CREATE TABLE IF NOT EXISTS form_fields (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id   INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  label      TEXT NOT NULL,
  field_type TEXT NOT NULL DEFAULT 'text',
  required   INTEGER NOT NULL DEFAULT 0,
  options    TEXT,
  position   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_fields_event ON form_fields(event_id, position);

CREATE TABLE IF NOT EXISTS registrations (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id      INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'confirmed',
  answers       TEXT,
  token         TEXT NOT NULL UNIQUE,
  checked_in_at TEXT,
  created_at    TEXT NOT NULL DEFAULT (${NOW_UTC}),
  UNIQUE (event_id, email)
);
CREATE INDEX IF NOT EXISTS idx_reg_event ON registrations(event_id, status);
CREATE INDEX IF NOT EXISTS idx_reg_email ON registrations(email);
`;

raw.exec(SCHEMA);

/** Driver returns null-prototype objects; normalise to plain objects. */
const plain = (row) => (row == null ? row : Object.assign({}, row));

/** `undefined` is not a valid SQLite binding, so coerce it to NULL. */
const args = (params) => params.map((p) => (p === undefined ? null : p));

const db = {
  file: DB_FILE,

  exec(sql) {
    raw.exec(sql);
  },

  run(sql, ...params) {
    return raw.prepare(sql).run(...args(params));
  },

  get(sql, ...params) {
    return plain(raw.prepare(sql).get(...args(params)));
  },

  all(sql, ...params) {
    return raw.prepare(sql).all(...args(params)).map(plain);
  },

  /** Compile once, execute many times. */
  prepare(sql) {
    const stmt = raw.prepare(sql);
    return {
      run: (...p) => stmt.run(...args(p)),
      get: (...p) => plain(stmt.get(...args(p))),
      all: (...p) => stmt.all(...args(p)).map(plain),
    };
  },

  /** Wrap `fn` in a transaction, rolling back on any thrown error. */
  tx(fn) {
    raw.exec('BEGIN');
    try {
      const result = fn();
      raw.exec('COMMIT');
      return result;
    } catch (err) {
      raw.exec('ROLLBACK');
      throw err;
    }
  },
};

module.exports = db;
