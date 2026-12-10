'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { normalizeEmail } = require('../utils');

const router = express.Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 8;
const BCRYPT_ROUNDS = 12;

/** Only allow relative redirect targets so `?next=` cannot be an open redirect. */
function safeNext(value, fallback = '/dashboard') {
  const next = String(value || '');
  return next.startsWith('/') && !next.startsWith('//') ? next : fallback;
}

/** Replace the session id after a privilege change to prevent session fixation. */
function establishSession(req, orgId, callback) {
  req.session.regenerate((err) => {
    if (err) return callback(err);
    req.session.orgId = orgId;
    return req.session.save(callback);
  });
}

router.get('/signup', (req, res) => {
  if (req.org) return res.redirect('/dashboard');
  res.render('auth/signup', {
    title: 'Create your organization account',
    values: {},
    errors: {},
    next: safeNext(req.query.next),
  });
});

router.post('/signup', (req, res, next) => {
  const name = String(req.body.name || '').trim();
  const email = normalizeEmail(req.body.email);
  const password = String(req.body.password || '');
  const nextUrl = safeNext(req.body.next);
  const errors = {};

  if (!name) errors.name = 'Tell us what your organization is called.';
  if (!EMAIL_RE.test(email)) errors.email = 'Enter a valid email address.';
  if (password.length < MIN_PASSWORD) {
    errors.password = `Use at least ${MIN_PASSWORD} characters.`;
  }
  if (!errors.email && db.get('SELECT id FROM organizations WHERE email = ?', email)) {
    errors.email = 'That email already has an account. Try signing in instead.';
  }

  if (Object.keys(errors).length) {
    return res.status(422).render('auth/signup', {
      title: 'Create your organization account',
      values: { name, email },
      errors,
      next: nextUrl,
    });
  }

  const info = db.run(
    'INSERT INTO organizations (name, email, password_hash) VALUES (?, ?, ?)',
    name,
    email,
    bcrypt.hashSync(password, BCRYPT_ROUNDS)
  );

  establishSession(req, Number(info.lastInsertRowid), (err) => {
    if (err) return next(err);
    req.flash('success', `Welcome aboard, ${name}! Create your first event to get started.`);
    res.redirect(nextUrl);
  });
});

router.get('/login', (req, res) => {
  if (req.org) return res.redirect('/dashboard');
  res.render('auth/login', {
    title: 'Sign in',
    values: {},
    errors: {},
    next: safeNext(req.query.next),
  });
});

router.post('/login', (req, res, next) => {
  const email = normalizeEmail(req.body.email);
  const password = String(req.body.password || '');
  const nextUrl = safeNext(req.body.next);

  const org = db.get('SELECT * FROM organizations WHERE email = ?', email);
  const ok = org ? bcrypt.compareSync(password, org.password_hash) : false;

  if (!ok) {
    // Deliberately vague: do not reveal whether the email exists.
    return res.status(401).render('auth/login', {
      title: 'Sign in',
      values: { email },
      errors: { form: 'Email or password is incorrect.' },
      next: nextUrl,
    });
  }

  establishSession(req, org.id, (err) => {
    if (err) return next(err);
    req.flash('success', `Signed in as ${org.email}.`);
    res.redirect(nextUrl);
  });
});

router.post('/logout', (req, res, next) => {
  req.session.destroy((err) => {
    if (err) return next(err);
    res.clearCookie('ep.sid');
    res.redirect('/');
  });
});

module.exports = router;
