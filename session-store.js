'use strict';

/**
 * A minimal SQLite-backed session store so that logins survive a server
 * restart without pulling in a native dependency (connect-sqlite3 would need
 * the `sqlite3` package, which requires a compiler on many machines).
 */

const session = require('express-session');
const db = require('./db');

const DAY = 24 * 60 * 60 * 1000;

class SqliteSessionStore extends session.Store {
  constructor(options = {}) {
    super();
    this.ttl = options.ttl || 14 * DAY;
    db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        sid     TEXT PRIMARY KEY,
        expires INTEGER NOT NULL,
        data    TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires);
    `);
    const timer = setInterval(() => this.cleanup(), 60 * 60 * 1000);
    if (typeof timer.unref === 'function') timer.unref();
  }

  cleanup() {
    db.run('DELETE FROM sessions WHERE expires < ?', Date.now());
  }

  get(sid, callback) {
    try {
      const row = db.get('SELECT data, expires FROM sessions WHERE sid = ?', sid);
      if (!row) return callback(null, null);
      if (row.expires < Date.now()) {
        db.run('DELETE FROM sessions WHERE sid = ?', sid);
        return callback(null, null);
      }
      return callback(null, JSON.parse(row.data));
    } catch (err) {
      return callback(err);
    }
  }

  set(sid, sess, callback) {
    try {
      const expires = Date.now() + this.ttl;
      db.run(
        `INSERT INTO sessions (sid, expires, data) VALUES (?, ?, ?)
         ON CONFLICT(sid) DO UPDATE SET expires = excluded.expires, data = excluded.data`,
        sid,
        expires,
        JSON.stringify(sess)
      );
      return callback(null);
    } catch (err) {
      return callback(err);
    }
  }

  destroy(sid, callback) {
    try {
      db.run('DELETE FROM sessions WHERE sid = ?', sid);
      return callback(null);
    } catch (err) {
      return callback(err);
    }
  }

  touch(sid, sess, callback) {
    try {
      db.run('UPDATE sessions SET expires = ? WHERE sid = ?', Date.now() + this.ttl, sid);
      return callback(null);
    } catch (err) {
      return callback(err);
    }
  }
}

module.exports = SqliteSessionStore;
