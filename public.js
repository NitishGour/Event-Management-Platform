'use strict';

const express = require('express');
const db = require('../db');
const mailer = require('../mailer');
const {
  randomToken,
  normalizeEmail,
  parseJson,
  confirmedCount,
  waitlistCount,
} = require('../utils');

const router = express.Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Load an event by public slug. Drafts are treated as non-existent so an
 * organizer can build an event before it goes live.
 */
function findPublicEvent(slug) {
  const event = db.get(
    `SELECT * FROM events WHERE slug = ? AND status IN ('published', 'closed')`,
    slug
  );
  if (!event) return null;
  event.org = db.get('SELECT id, name, email FROM organizations WHERE id = ?', event.org_id);
  event.fields = db.all(
    'SELECT * FROM form_fields WHERE event_id = ? ORDER BY position, id',
    event.id
  );
  return event;
}

/** Derived registration state used by both the event page and the POST handler. */
function eventState(event) {
  const confirmed = confirmedCount(db, event.id);
  const waitlisted = waitlistCount(db, event.id);
  const capacity = event.capacity || null;
  const seatsLeft = capacity ? Math.max(0, capacity - confirmed) : null;
  const isFull = capacity !== null && confirmed >= capacity;
  const isOpen = event.status === 'published' && (!isFull || Boolean(event.allow_waitlist));
  return {
    confirmed,
    waitlisted,
    capacity,
    seatsLeft,
    isFull,
    isOpen,
    accepting: isOpen ? (isFull ? 'waitlist' : 'confirmed') : 'closed',
  };
}

/** GET / — marketing home page plus a directory of upcoming public events. */
router.get('/', (req, res) => {
  const upcoming = db.all(
    `SELECT e.*, o.name AS org_name,
            (SELECT COUNT(*) FROM registrations r
              WHERE r.event_id = e.id AND r.status = 'confirmed') AS confirmed_count
       FROM events e
       JOIN organizations o ON o.id = e.org_id
      WHERE e.status = 'published'
      ORDER BY (e.start_at IS NULL), e.start_at ASC
      LIMIT 6`
  );
  const stats = {
    events: db.get(`SELECT COUNT(*) AS n FROM events WHERE status = 'published'`).n,
    registrations: db.get(`SELECT COUNT(*) AS n FROM registrations WHERE status = 'confirmed'`).n,
    orgs: db.get('SELECT COUNT(*) AS n FROM organizations').n,
  };
  res.render('home', { title: 'Free event registration', upcoming, stats });
});

/** GET /events/:slug — the public landing page for one event. */
router.get('/events/:slug', (req, res) => {
  const event = findPublicEvent(req.params.slug);
  if (!event) {
    return res.status(404).render('errors/error', {
      title: 'Event not found',
      status: 404,
      heading: 'Event not found',
      message: 'This event page does not exist or has not been published yet.',
    });
  }
  res.render('public/event', {
    title: event.title,
    event,
    state: eventState(event),
    errors: {},
    values: {},
  });
});

/** POST /events/:slug/register — the free registration submission. */
router.post('/events/:slug/register', (req, res, next) => {
  const event = findPublicEvent(req.params.slug);
  if (!event) {
    return res.status(404).render('errors/error', {
      title: 'Event not found',
      status: 404,
      heading: 'Event not found',
      message: 'This event page does not exist or has not been published yet.',
    });
  }

  const state = eventState(event);
  const errors = {};
  const values = {};

  const name = String(req.body.name || '').trim();
  const email = normalizeEmail(req.body.email);
  values.name = name;
  values.email = email;

  if (!name) errors.name = 'Your name is required.';
  if (!EMAIL_RE.test(email)) errors.email = 'Enter a valid email address.';

  // The POST endpoint is reachable directly, so re-check that the event is
  // actually accepting registrations rather than trusting the rendered form.
  if (!state.isOpen) {
    return res.status(409).render('public/event', {
      title: event.title,
      event,
      state,
      errors: { form: 'Registration for this event is closed.' },
      values,
    });
  }

  // Validate the organizer-defined questions.
  const answers = [];
  for (const field of event.fields) {
    const key = `field_${field.id}`;
    const raw = req.body[key];
    const options = parseJson(field.options, []);
    let value;

    if (field.field_type === 'checkbox') {
      const checked = Boolean(raw);
      value = checked ? 'Yes' : 'No';
      if (field.required && !checked) errors[key] = 'Please tick this box to continue.';
    } else {
      value = String(raw == null ? '' : raw).trim();
      if (field.required && !value) errors[key] = 'This field is required.';
      if (field.field_type === 'select' && value && !options.includes(value)) {
        errors[key] = 'Choose one of the listed options.';
      }
    }
    values[key] = value;
    answers.push({ id: field.id, label: field.label, value });
  }

  // Refuse duplicates up front with a friendly message.
  if (!errors.email) {
    const existing = db.get(
      'SELECT token FROM registrations WHERE event_id = ? AND email = ?',
      event.id,
      email
    );
    if (existing) {
      req.flash('info', 'You are already registered for this event — here is your registration.');
      return res.redirect(`/registrations/${existing.token}`);
    }
  }

  if (Object.keys(errors).length) {
    return res.status(422).render('public/event', {
      title: event.title,
      event,
      state,
      errors,
      values,
    });
  }

  // Decide confirmed vs. waitlisted based on remaining capacity.
  let status = 'confirmed';
  if (state.capacity !== null && state.confirmed >= state.capacity) {
    if (!event.allow_waitlist) {
      return res.status(409).render('public/event', {
        title: event.title,
        event,
        state,
        errors: { form: 'Sorry, this event is now full and is not taking a waitlist.' },
        values,
      });
    }
    status = 'waitlisted';
  }

  const token = randomToken();

  try {
    db.run(
      `INSERT INTO registrations (event_id, name, email, status, answers, token)
       VALUES (?, ?, ?, ?, ?, ?)`,
      event.id,
      name,
      email,
      status,
      JSON.stringify(answers),
      token
    );
  } catch (err) {
    // Unique constraint on (event_id, email) — a double-submit race.
    if (String(err.message).includes('UNIQUE')) {
      const existing = db.get(
        'SELECT token FROM registrations WHERE event_id = ? AND email = ?',
        event.id,
        email
      );
      if (existing) return res.redirect(`/registrations/${existing.token}`);
    }
    return next(err);
  }

  const registration = db.get('SELECT * FROM registrations WHERE token = ?', token);

  // Emails are fire-and-forget so a slow SMTP server never delays the redirect.
  mailer.sendRegistrationConfirmation({ registration, event, org: event.org });
  mailer.sendOrganiserNotification({
    registration,
    event,
    org: event.org,
    confirmedTotal: confirmedCount(db, event.id),
  });

  req.flash(
    'success',
    status === 'waitlisted'
      ? 'The event is full, so you have been added to the waitlist. We will email you if a seat opens up.'
      : 'You are registered! A confirmation email is on its way.'
  );
  res.redirect(`/registrations/${token}`);
});

/** GET /registrations/:token — attendee self-service page. */
router.get('/registrations/:token', (req, res) => {
  const registration = db.get('SELECT * FROM registrations WHERE token = ?', req.params.token);
  if (!registration) {
    return res.status(404).render('errors/error', {
      title: 'Registration not found',
      status: 404,
      heading: 'Registration not found',
      message: 'That link is invalid or has expired.',
    });
  }
  const event = db.get('SELECT * FROM events WHERE id = ?', registration.event_id);
  const org = db.get('SELECT id, name FROM organizations WHERE id = ?', event.org_id);

  res.render('public/manage', {
    title: `Your registration - ${event.title}`,
    event,
    org,
    registration,
    answers: parseJson(registration.answers, []),
    state: eventState(event),
  });
});

/** POST /registrations/:token/cancel — attendee cancels their own seat. */
router.post('/registrations/:token/cancel', (req, res) => {
  const registration = db.get('SELECT * FROM registrations WHERE token = ?', req.params.token);
  if (!registration) return res.redirect('/');

  const event = db.get('SELECT * FROM events WHERE id = ?', registration.event_id);

  if (registration.status !== 'cancelled') {
    db.tx(() => {
      db.run(`UPDATE registrations SET status = 'cancelled' WHERE id = ?`, registration.id);

      // Promote the longest-waiting person when a confirmed seat is freed.
      if (registration.status === 'confirmed' && event.allow_waitlist) {
        const next = db.get(
          `SELECT id, name, email, token FROM registrations
            WHERE event_id = ? AND status = 'waitlisted'
            ORDER BY created_at ASC, id ASC LIMIT 1`,
          event.id
        );
        if (next) {
          db.run(`UPDATE registrations SET status = 'confirmed' WHERE id = ?`, next.id);
          const promoted = db.get('SELECT * FROM registrations WHERE id = ?', next.id);
          const org = db.get('SELECT id, name, email FROM organizations WHERE id = ?', event.org_id);
          mailer.sendRegistrationConfirmation({ registration: promoted, event, org });
        }
      }
    });
    req.flash('success', 'Your registration has been cancelled.');
  }

  res.redirect(`/registrations/${registration.token}`);
});

module.exports = router;
