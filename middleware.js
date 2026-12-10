'use strict';

const crypto = require('crypto');
const db = require('./db');
const { formatDateTime } = require('./utils');

/** Constant-time string comparison that never throws on length mismatch. */
function safeEqual(a, b) {
  const left = Buffer.from(String(a == null ? '' : a));
  const right = Buffer.from(String(b == null ? '' : b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

/**
 * One-shot flash messages stored in the session and exposed to views as
 * `flashes` for exactly one render.
 */
function flashMessages(req, res, next) {
  req.flash = (type, message) => {
    if (!req.session.flash) req.session.flash = [];
    req.session.flash.push({ type, message });
  };
  res.locals.flashes = req.session.flash || [];
  req.session.flash = [];
  next();
}

/**
 * Synchroniser-token CSRF protection. Every rendered form embeds `_csrf`,
 * which must match the token held in the session. This runs after the body
 * parser (and after multer for multipart forms) so `req.body` is populated.
 */
function csrfProtection(req, res, next) {
  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(24).toString('base64url');
  }
  res.locals.csrfToken = req.session.csrfToken;

  const mutating = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
  if (!mutating) return next();

  const sent =
    (req.body && (req.body._csrf || req.body.csrfToken)) || req.get('x-csrf-token');

  if (!safeEqual(sent, req.session.csrfToken)) {
    return res.status(403).render('errors/error', {
      title: 'Request blocked',
      status: 403,
      heading: 'Request blocked',
      message:
        'Your session token was missing or stale. Go back, reload the page and try again.',
    });
  }
  next();
}

/** Attach the signed-in organization (if any) to the request and views. */
function loadCurrentOrg(req, res, next) {
  if (req.session.orgId) {
    req.org = db.get('SELECT * FROM organizations WHERE id = ?', req.session.orgId) || null;
    if (!req.org) delete req.session.orgId;
  }
  res.locals.currentOrg = req.org || null;
  res.locals.currentPath = req.path;
  res.locals.formatDateTime = formatDateTime;
  res.locals.query = req.query || {};
  next();
}

/** Gate for dashboard routes. */
function requireAuth(req, res, next) {
  if (req.org) return next();
  req.flash('error', 'Please sign in to open your dashboard.');
  const target = req.method === 'GET' ? req.originalUrl : '/dashboard';
  return res.redirect(`/login?next=${encodeURIComponent(target)}`);
}

/**
 * Load an event and assert the signed-in organization owns it. Returns 404
 * rather than 403 for other people's events so we do not leak their existence.
 */
function loadOwnedEvent(req, res, next) {
  const id = Number(req.params.id);
  const event = Number.isInteger(id)
    ? db.get('SELECT * FROM events WHERE id = ?', id)
    : null;

  if (!event || event.org_id !== req.org.id) {
    return res.status(404).render('errors/error', {
      title: 'Event not found',
      status: 404,
      heading: 'Event not found',
      message: 'This event does not exist, or it belongs to another organization.',
    });
  }
  req.event = event;
  res.locals.event = event;
  next();
}

module.exports = {
  flashMessages,
  csrfProtection,
  loadCurrentOrg,
  requireAuth,
  loadOwnedEvent,
  safeEqual,
};
