'use strict';

const crypto = require('crypto');

/** Turn an arbitrary string into a URL-safe slug: "My Great Event!" -> "my-great-event". */
function slugify(input) {
  return String(input || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/**
 * Build a slug for `name`, appending -2, -3, ... until it is unique in `table`.
 * `table` and `column` are trusted identifiers supplied by our own code (never
 * by the user), so interpolating them here is safe.
 */
function uniqueSlug(db, table, name, { column = 'slug', ignoreId = null } = {}) {
  const base = slugify(name) || 'item';
  const find = db.prepare(
    `SELECT id FROM ${table} WHERE ${column} = ? AND id IS NOT ? LIMIT 1`
  );
  let candidate = base;
  let n = 1;
  while (find.get(candidate, ignoreId)) {
    n += 1;
    candidate = `${base}-${n}`;
  }
  return candidate;
}

/** Cryptographically-random URL-safe token, used for manage/cancel links. */
function randomToken(bytes = 16) {
  return crypto.randomBytes(bytes).toString('base64url');
}

/** Keep only digits so we can accept "+86 138-0000-0000" style input. */
function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

/**
 * Format a stored datetime string for display in a given IANA timezone.
 * Falls back to the raw value if it cannot be parsed.
 */
function formatDateTime(value, timezone = 'Asia/Shanghai', opts = {}) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  try {
    return new Intl.DateTimeFormat('en-GB', {
      dateStyle: opts.dateStyle || 'medium',
      timeStyle: opts.timeStyle || 'short',
      timeZone: timezone || 'Asia/Shanghai',
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

/** RFC-4180 style CSV cell escaping. */
function csvCell(value) {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/** Convert an array of plain objects into a CSV string using `columns`. */
function toCsv(rows, columns) {
  const header = columns.map((c) => csvCell(c.label)).join(',');
  const body = rows.map((row) => columns.map((c) => csvCell(row[c.key])).join(','));
  return [header, ...body].join('\r\n') + '\r\n';
}

/** Safely parse a JSON column, returning a fallback on malformed data. */
function parseJson(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

/** Count confirmed seats used for an event. */
function confirmedCount(db, eventId) {
  const row = db
    .prepare(`SELECT COUNT(*) AS n FROM registrations WHERE event_id = ? AND status = 'confirmed'`)
    .get(eventId);
  return row ? row.n : 0;
}

/** Count people waiting for a seat. */
function waitlistCount(db, eventId) {
  const row = db
    .prepare(`SELECT COUNT(*) AS n FROM registrations WHERE event_id = ? AND status = 'waitlisted'`)
    .get(eventId);
  return row ? row.n : 0;
}

module.exports = {
  slugify,
  uniqueSlug,
  randomToken,
  normalizeEmail,
  formatDateTime,
  csvCell,
  toCsv,
  parseJson,
  confirmedCount,
  waitlistCount,
};
