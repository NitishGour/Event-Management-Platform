'use strict';

const express = require('express');
const db = require('../db');
const { requireAuth, loadOwnedEvent } = require('../middleware');
const { uniqueSlug, parseJson, toCsv, confirmedCount, waitlistCount } = require('../utils');
const { uploadedBannerUrl, removeUploadedFile } = require('../upload');

const router = express.Router();

const FIELD_TYPES = [
  { value: 'text', label: 'Short text' },
  { value: 'textarea', label: 'Paragraph' },
  { value: 'select', label: 'Dropdown' },
  { value: 'checkbox', label: 'Checkbox' },
];
const FIELD_TYPE_VALUES = FIELD_TYPES.map((t) => t.value);

const TIMEZONES = [
  'Asia/Shanghai',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Asia/Kolkata',
  'Europe/London',
  'Europe/Berlin',
  'America/New_York',
  'America/Los_Angeles',
  'Australia/Sydney',
  'UTC',
];

const EVENT_STATUSES = ['draft', 'published', 'closed'];

/** Everything under /dashboard requires a signed-in organization. */
router.use(requireAuth);

/* -------------------------------------------------------------------------- */
/* Form parsing helpers                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Read the dynamic "custom questions" rows. Inputs are named with an explicit
 * index (`field_label[0]`, `field_type[0]`, ...) so that unchecked checkboxes
 * cannot desynchronise the columns.
 */
function readFormFields(body, eventId = null) {
  const labels = body.field_label || {};
  const types = body.field_type || {};
  const options = body.field_options || {};
  const required = body.field_required || {};

  const rows = [];
  Object.keys(labels)
    .sort((a, b) => Number(a) - Number(b))
    .forEach((key) => {
      const label = String(labels[key] || '').trim();
      if (!label) return;
      const fieldType = FIELD_TYPE_VALUES.includes(types[key]) ? types[key] : 'text';
      const optionsList =
        fieldType === 'select'
          ? String(options[key] || '')
              .split('\n')
              .map((s) => s.trim())
              .filter(Boolean)
          : [];
      rows.push({
        event_id: eventId,
        label: label.slice(0, 120),
        field_type: fieldType,
        options: optionsList.length ? JSON.stringify(optionsList) : null,
        required: required[key] ? 1 : 0,
        position: rows.length,
      });
    });
  return rows;
}

/** Replace an event's custom questions with the submitted set. */
function replaceFormFields(eventId, rows) {
  db.run('DELETE FROM form_fields WHERE event_id = ?', eventId);
  const insert = db.prepare(
    `INSERT INTO form_fields (event_id, label, field_type, options, required, position)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  rows.forEach((row, index) => {
    insert.run(eventId, row.label, row.field_type, row.options, row.required, index);
  });
}

/** Validate the core event fields, returning normalized values + errors. */
function readEventForm(body) {
  const values = {
    title: String(body.title || '').trim(),
    summary: String(body.summary || '').trim(),
    description: String(body.description || ''),
    venue: String(body.venue || '').trim(),
    start_at: String(body.start_at || '').trim(),
    end_at: String(body.end_at || '').trim(),
    timezone: TIMEZONES.includes(body.timezone) ? body.timezone : 'Asia/Shanghai',
    capacity: String(body.capacity || '').trim(),
    allow_waitlist: body.allow_waitlist ? 1 : 0,
    status: EVENT_STATUSES.includes(body.status) ? body.status : 'draft',
  };

  const errors = {};
  if (!values.title) {
    errors.title = 'Give your event a title.';
  } else if (values.title.length > 140) {
    errors.title = 'Keep the title under 140 characters.';
  }
  if (values.capacity && !/^\d+$/.test(values.capacity)) {
    errors.capacity = 'Capacity must be a whole number.';
  } else if (values.capacity && Number(values.capacity) < 1) {
    errors.capacity = 'Capacity must be at least 1.';
  }
  if (values.start_at && Number.isNaN(Date.parse(values.start_at))) {
    errors.start_at = 'Enter a valid start date and time.';
  }
  if (values.end_at && Number.isNaN(Date.parse(values.end_at))) {
    errors.end_at = 'Enter a valid end date and time.';
  }
  if (
    values.start_at &&
    values.end_at &&
    !errors.start_at &&
    !errors.end_at &&
    Date.parse(values.end_at) < Date.parse(values.start_at)
  ) {
    errors.end_at = 'The end time must be after the start time.';
  }

  return { values, errors };
}

/** Shape used to re-render the event form (both create and edit). */
function formViewModel(event, fields, values, errors) {
  return {
    event,
    errors,
    values,
    fields: fields.map((f) => ({
      label: f.label,
      field_type: f.field_type,
      optionsText: parseJson(f.options, []).join('\n'),
      required: Boolean(f.required),
    })),
    fieldTypes: FIELD_TYPES,
    timezones: TIMEZONES,
  };
}

/** Values extracted from an event row, for pre-filling the edit form. */
function valuesFromEvent(event) {
  return {
    title: event.title,
    summary: event.summary || '',
    description: event.description || '',
    venue: event.venue || '',
    start_at: event.start_at || '',
    end_at: event.end_at || '',
    timezone: event.timezone,
    capacity: event.capacity == null ? '' : String(event.capacity),
    allow_waitlist: Boolean(event.allow_waitlist),
    status: event.status,
  };
}

/* -------------------------------------------------------------------------- */
/* Overview                                                                    */
/* -------------------------------------------------------------------------- */

router.get('/', (req, res) => {
  const events = db.all(
    `SELECT e.*,
            (SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id AND r.status = 'confirmed')  AS confirmed_count,
            (SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id AND r.status = 'waitlisted') AS waitlist_count,
            (SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id AND r.checked_in_at IS NOT NULL) AS checked_in_count
       FROM events e
      WHERE e.org_id = ?
      ORDER BY e.created_at DESC, e.id DESC`,
    req.org.id
  );

  const totals = {
    events: events.length,
    published: events.filter((e) => e.status === 'published').length,
    registrations: events.reduce((sum, e) => sum + e.confirmed_count, 0),
    waitlisted: events.reduce((sum, e) => sum + e.waitlist_count, 0),
  };

  res.render('dashboard/overview', { title: 'Dashboard', events, totals });
});

/* -------------------------------------------------------------------------- */
/* Create                                                                      */
/* -------------------------------------------------------------------------- */

router.get('/events/new', (req, res) => {
  res.render('dashboard/event-form', {
    title: 'New event',
    mode: 'create',
    ...formViewModel(null, [], { timezone: 'Asia/Shanghai', allow_waitlist: true, status: 'draft' }, {}),
  });
});

router.post('/events', (req, res) => {
  const { values, errors } = readEventForm(req.body);
  const fields = readFormFields(req.body);
  const bannerUrl = uploadedBannerUrl(req);

  if (Object.keys(errors).length) {
    if (bannerUrl) removeUploadedFile(bannerUrl);
    return res.status(422).render('dashboard/event-form', {
      title: 'New event',
      mode: 'create',
      ...formViewModel(null, fields, values, errors),
    });
  }

  const slug = uniqueSlug(db, 'events', values.title);

  const eventId = db.tx(() => {
    const info = db.run(
      `INSERT INTO events
         (org_id, title, slug, summary, description, banner_url, venue,
          start_at, end_at, timezone, capacity, status, allow_waitlist)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      req.org.id,
      values.title,
      slug,
      values.summary || null,
      values.description || null,
      bannerUrl,
      values.venue || null,
      values.start_at || null,
      values.end_at || null,
      values.timezone,
      values.capacity ? Number(values.capacity) : null,
      values.status,
      values.allow_waitlist
    );
    const id = Number(info.lastInsertRowid);
    replaceFormFields(id, fields);
    return id;
  });

  req.flash(
    'success',
    values.status === 'published'
      ? 'Event published. Share the public link to start collecting registrations.'
      : 'Draft saved. Publish it when you are ready to go live.'
  );
  res.redirect(`/dashboard/events/${eventId}`);
});

/* -------------------------------------------------------------------------- */
/* Read one                                                                    */
/* -------------------------------------------------------------------------- */

router.get('/events/:id', loadOwnedEvent, (req, res) => {
  const event = req.event;
  const registrations = db.all(
    `SELECT * FROM registrations WHERE event_id = ?
      ORDER BY created_at DESC, id DESC LIMIT 8`,
    event.id
  );
  res.render('dashboard/event-detail', {
    title: event.title,
    event,
    fields: db.all(
      'SELECT * FROM form_fields WHERE event_id = ? ORDER BY position, id',
      event.id
    ),
    registrations,
    stats: {
      confirmed: confirmedCount(db, event.id),
      waitlisted: waitlistCount(db, event.id),
      checkedIn: db.get(
        'SELECT COUNT(*) AS n FROM registrations WHERE event_id = ? AND checked_in_at IS NOT NULL',
        event.id
      ).n,
    },
  });
});

/* -------------------------------------------------------------------------- */
/* Update                                                                      */
/* -------------------------------------------------------------------------- */

router.get('/events/:id/edit', loadOwnedEvent, (req, res) => {
  const fields = db.all(
    'SELECT * FROM form_fields WHERE event_id = ? ORDER BY position, id',
    req.event.id
  );
  res.render('dashboard/event-form', {
    title: `Edit ${req.event.title}`,
    mode: 'edit',
    ...formViewModel(req.event, fields, valuesFromEvent(req.event), {}),
  });
});

router.post('/events/:id', loadOwnedEvent, (req, res) => {
  const event = req.event;
  const { values, errors } = readEventForm(req.body);
  const fields = readFormFields(req.body, event.id);
  const newBanner = uploadedBannerUrl(req);
  const removeBanner = Boolean(req.body.remove_banner) && !newBanner;

  if (Object.keys(errors).length) {
    if (newBanner) removeUploadedFile(newBanner);
    return res.status(422).render('dashboard/event-form', {
      title: `Edit ${event.title}`,
      mode: 'edit',
      ...formViewModel(event, fields, values, errors),
    });
  }

  let bannerUrl = event.banner_url;
  if (newBanner) {
    if (event.banner_url) removeUploadedFile(event.banner_url);
    bannerUrl = newBanner;
  } else if (removeBanner) {
    if (event.banner_url) removeUploadedFile(event.banner_url);
    bannerUrl = null;
  }

  db.tx(() => {
    db.run(
      `UPDATE events SET
         title = ?, slug = ?, summary = ?, description = ?, banner_url = ?, venue = ?,
         start_at = ?, end_at = ?, timezone = ?, capacity = ?, status = ?,
         allow_waitlist = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ?`,
      values.title,
      uniqueSlug(db, 'events', values.title, { ignoreId: event.id }),
      values.summary || null,
      values.description || null,
      bannerUrl,
      values.venue || null,
      values.start_at || null,
      values.end_at || null,
      values.timezone,
      values.capacity ? Number(values.capacity) : null,
      values.status,
      values.allow_waitlist,
      event.id
    );
    replaceFormFields(event.id, fields);
  });

  req.flash('success', 'Event updated.');
  res.redirect(`/dashboard/events/${event.id}`);
});

/* -------------------------------------------------------------------------- */
/* Lifecycle: publish / close / reopen / delete                                */
/* -------------------------------------------------------------------------- */

router.post('/events/:id/status', loadOwnedEvent, (req, res) => {
  const next = EVENT_STATUSES.includes(req.body.status) ? req.body.status : null;
  if (!next) {
    req.flash('error', 'Unknown status.');
    return res.redirect(`/dashboard/events/${req.event.id}`);
  }
  db.run(
    `UPDATE events SET status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
    next,
    req.event.id
  );
  const messages = {
    published: 'Event published — the public page is live.',
    closed: 'Registration closed. The event page stays visible but no longer accepts sign-ups.',
    draft: 'Event moved back to draft and hidden from the public.',
  };
  req.flash('success', messages[next]);
  res.redirect(`/dashboard/events/${req.event.id}`);
});

router.post('/events/:id/delete', loadOwnedEvent, (req, res) => {
  if (req.event.banner_url) removeUploadedFile(req.event.banner_url);
  db.run('DELETE FROM events WHERE id = ?', req.event.id); // cascades registrations + fields
  req.flash('success', `Deleted "${req.event.title}".`);
  res.redirect('/dashboard');
});

/* -------------------------------------------------------------------------- */
/* Attendees                                                                   */
/* -------------------------------------------------------------------------- */

/** Shared row-building for the attendee table and the CSV export. */
function buildAttendeeRows(event) {
  const regs = db.all(
    `SELECT * FROM registrations WHERE event_id = ? ORDER BY created_at ASC, id ASC`,
    event.id
  );
  const fields = db.all(
    'SELECT * FROM form_fields WHERE event_id = ? ORDER BY position, id',
    event.id
  );

  // Column set = current questions, plus any question that has since been
  // removed but still has answers recorded against it.
  const columns = fields.map((f) => ({ id: f.id, label: f.label }));
  const known = new Set(columns.map((c) => c.id));
  for (const reg of regs) {
    for (const answer of parseJson(reg.answers, [])) {
      if (!known.has(answer.id)) {
        known.add(answer.id);
        columns.push({ id: answer.id, label: `${answer.label} (removed)` });
      }
    }
  }

  const rows = regs.map((reg) => {
    const answers = parseJson(reg.answers, []);
    const byId = new Map(answers.map((a) => [a.id, a.value]));
    const row = {
      id: reg.id,
      name: reg.name,
      email: reg.email,
      status: reg.status,
      created_at: reg.created_at,
      checked_in_at: reg.checked_in_at,
      token: reg.token,
      answers,
    };
    for (const col of columns) row[`f${col.id}`] = byId.get(col.id) || '';
    return row;
  });

  return { columns, rows };
}

router.get('/events/:id/registrations', loadOwnedEvent, (req, res) => {
  const { columns, rows } = buildAttendeeRows(req.event);
  const q = String(req.query.q || '').trim().toLowerCase();
  const status = ['confirmed', 'waitlisted', 'cancelled'].includes(req.query.status)
    ? req.query.status
    : '';

  const filtered = rows.filter((row) => {
    if (status && row.status !== status) return false;
    if (!q) return true;
    return (
      row.name.toLowerCase().includes(q) ||
      row.email.toLowerCase().includes(q) ||
      row.answers.some((a) => String(a.value).toLowerCase().includes(q))
    );
  });

  res.render('dashboard/registrations', {
    title: `Attendees - ${req.event.title}`,
    event: req.event,
    columns,
    rows: filtered,
    totalRows: rows.length,
    filters: { q: req.query.q || '', status },
  });
});

router.get('/events/:id/registrations.csv', loadOwnedEvent, (req, res) => {
  const { columns, rows } = buildAttendeeRows(req.event);
  const csv = toCsv(
    rows,
    [
      { key: 'name', label: 'Name' },
      { key: 'email', label: 'Email' },
      { key: 'status', label: 'Status' },
      { key: 'created_at', label: 'Registered at (UTC)' },
      { key: 'checked_in_at', label: 'Checked in at (UTC)' },
      ...columns.map((c) => ({ key: `f${c.id}`, label: c.label })),
    ]
  );

  const filename = `${req.event.slug}-attendees.csv`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(csv);
});

router.post('/events/:id/registrations/:rid/checkin', loadOwnedEvent, (req, res) => {
  const reg = db.get(
    'SELECT * FROM registrations WHERE id = ? AND event_id = ?',
    Number(req.params.rid),
    req.event.id
  );
  if (!reg) {
    req.flash('error', 'That registration no longer exists.');
    return res.redirect(`/dashboard/events/${req.event.id}/registrations`);
  }
  // Toggle so the same button works for check-in and undo.
  db.run(
    `UPDATE registrations SET checked_in_at = ? WHERE id = ?`,
    reg.checked_in_at ? null : new Date().toISOString(),
    reg.id
  );
  req.flash('success', reg.checked_in_at ? `${reg.name} checked out.` : `${reg.name} checked in.`);
  res.redirect(`/dashboard/events/${req.event.id}/registrations${req.body.return_query || ''}`);
});

router.post('/events/:id/registrations/:rid/status', loadOwnedEvent, (req, res) => {
  const reg = db.get(
    'SELECT * FROM registrations WHERE id = ? AND event_id = ?',
    Number(req.params.rid),
    req.event.id
  );
  const next = ['confirmed', 'waitlisted', 'cancelled'].includes(req.body.status)
    ? req.body.status
    : null;

  if (!reg || !next) {
    req.flash('error', 'Could not update that registration.');
    return res.redirect(`/dashboard/events/${req.event.id}/registrations`);
  }

  db.run('UPDATE registrations SET status = ? WHERE id = ?', next, reg.id);
  req.flash('success', `${reg.name} is now marked "${next}".`);
  res.redirect(`/dashboard/events/${req.event.id}/registrations`);
});

router.post('/events/:id/registrations/:rid/delete', loadOwnedEvent, (req, res) => {
  const reg = db.get(
    'SELECT * FROM registrations WHERE id = ? AND event_id = ?',
    Number(req.params.rid),
    req.event.id
  );
  if (reg) {
    db.run('DELETE FROM registrations WHERE id = ?', reg.id);
    req.flash('success', `Removed ${reg.name} from the attendee list.`);
  }
  res.redirect(`/dashboard/events/${req.event.id}/registrations`);
});

module.exports = router;
