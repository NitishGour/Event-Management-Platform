'use strict';

/**
 * Demo data. Run with `npm run seed`.
 *
 * Recreates a demo organization (demo@eventplatform.test / demo1234) together
 * with a couple of published events, custom registration questions and a
 * handful of registrations — including a waitlist, so you can see the
 * capacity logic straight away.
 */

require('dotenv').config();

const bcrypt = require('bcryptjs');
const db = require('./db');

const DEMO_EMAIL = 'demo@eventplatform.test';
const DEMO_PASSWORD = 'demo1234';

/** "YYYY-MM-DDTHH:mm" in local time, which is what <input type="datetime-local"> posts. */
function localDateTime(daysFromNow, hour) {
  const date = new Date(Date.now() + daysFromNow * 24 * 60 * 60 * 1000);
  date.setHours(hour, 0, 0, 0);
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

const EVENTS = [
  {
    title: 'Product Design Meetup #12',
    summary: 'An evening of short talks on designing for trust, followed by drinks.',
    description:
      'Join us for three 15-minute talks from local product designers, then stay for ' +
      'networking over drinks.\n\nDoors open at 18:30. Talks start at 19:00 sharp.\n\n' +
      'Free to attend, but seats are limited — please release your seat if you can no longer make it.',
    venue: 'The Loft, 12 River Street',
    start_at: localDateTime(9, 19),
    end_at: localDateTime(9, 21),
    capacity: 40,
    allow_waitlist: 1,
    status: 'published',
    fields: [
      { label: 'Company or team', field_type: 'text', required: 0 },
      { label: 'Dietary requirements', field_type: 'select', required: 0, options: ['None', 'Vegetarian', 'Vegan', 'Gluten free'] },
      { label: 'What would you like to hear about?', field_type: 'textarea', required: 0 },
    ],
    registrations: [
      { name: 'Amara Okafor', email: 'amara@example.com', status: 'confirmed', answers: ['Northwind', 'Vegetarian', 'Design systems at scale'] },
      { name: 'Ben Silva', email: 'ben@example.com', status: 'confirmed', answers: ['Freelance', 'None', 'Accessibility'] },
      { name: 'Chloé Martin', email: 'chloe@example.com', status: 'confirmed', answers: ['Northwind', 'Vegan', ''] },
      { name: 'Daniel Wu', email: 'daniel@example.com', status: 'confirmed', answers: ['', 'None', 'Hiring designers'] },
    ],
  },
  {
    title: 'Community Hack Night',
    summary: 'Bring an idea, leave with a prototype. Beginners very welcome.',
    description:
      'A relaxed evening of building. There is no set theme — bring a side project, a bug ' +
      'you cannot crack, or just come and pair with someone.\n\n' +
      'We provide power, wifi, snacks and mentors. Seats are very limited, so sign up early.',
    venue: 'Maker Space, Ground Floor, 4 Mill Lane',
    start_at: localDateTime(16, 18),
    end_at: localDateTime(16, 22),
    capacity: 3,
    allow_waitlist: 1,
    status: 'published',
    fields: [
      { label: 'What are you planning to work on?', field_type: 'textarea', required: 1 },
      { label: 'What should we bring?', field_type: 'checkbox', required: 0 },
    ],
    registrations: [
      { name: 'Priya Raman', email: 'priya@example.com', status: 'confirmed', answers: ['A CLI for my photo library', 'No'] },
      { name: 'Tom Becker', email: 'tom@example.com', status: 'confirmed', answers: ['Learning Rust', 'Yes'] },
      { name: 'Nadia Haddad', email: 'nadia@example.com', status: 'confirmed', answers: ['Fixing my portfolio site', 'No'] },
      { name: 'Sam Fletcher', email: 'sam@example.com', status: 'waitlisted', answers: ['Pairing on a game jam idea', 'No'] },
      { name: 'Rui Chen', email: 'rui@example.com', status: 'waitlisted', answers: ['Nothing specific yet', 'Yes'] },
    ],
  },
  {
    title: 'Intro to Public Speaking (draft)',
    summary: 'A friendly workshop for first-time speakers.',
    description: 'Still putting the details together — this event is not published yet.',
    venue: 'To be confirmed',
    start_at: localDateTime(30, 18),
    end_at: localDateTime(30, 20),
    capacity: 15,
    allow_waitlist: 1,
    status: 'draft',
    fields: [{ label: 'Have you spoken publicly before?', field_type: 'select', required: 1, options: ['Never', 'Once or twice', 'Regularly'] }],
    registrations: [],
  },
];

function seed() {
  db.tx(() => {
    const existing = db.get('SELECT id FROM organizations WHERE email = ?', DEMO_EMAIL);
    if (existing) {
      // Cascade removes this org's events, questions and registrations, but we
      // also clear any other demo data so the script is safe to re-run.
      db.run('DELETE FROM organizations WHERE id = ?', existing.id);
    }
    db.run('DELETE FROM events WHERE title LIKE ?', '%(draft)%');

    const orgId = Number(
      db.run(
        'INSERT INTO organizations (name, email, password_hash) VALUES (?, ?, ?)',
        'Demo Events Collective',
        DEMO_EMAIL,
        bcrypt.hashSync(DEMO_PASSWORD, 12)
      ).lastInsertRowid
    );

    EVENTS.forEach((spec, index) => {
      const slugBase = spec.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const slug = index === 0 ? slugBase : `${slugBase}`;

      const eventId = Number(
        db.run(
          `INSERT INTO events
             (org_id, title, slug, summary, description, venue, start_at, end_at,
              timezone, capacity, status, allow_waitlist)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Asia/Shanghai', ?, ?, ?)`,
          orgId,
          spec.title,
          slug,
          spec.summary,
          spec.description,
          spec.venue,
          spec.start_at,
          spec.end_at,
          spec.capacity,
          spec.status,
          spec.allow_waitlist
        ).lastInsertRowid
      );

      const fieldRows = spec.fields.map((field, position) => {
        const info = db.run(
          `INSERT INTO form_fields (event_id, label, field_type, options, required, position)
           VALUES (?, ?, ?, ?, ?, ?)`,
          eventId,
          field.label,
          field.field_type,
          field.options ? JSON.stringify(field.options) : null,
          field.required ? 1 : 0,
          position
        );
        return { id: Number(info.lastInsertRowid), label: field.label, field_type: field.field_type };
      });

      spec.registrations.forEach((registration) => {
        const answers = fieldRows.map((field, i) => ({
          id: field.id,
          label: field.label,
          value:
            field.field_type === 'checkbox'
              ? registration.answers[i] || 'No'
              : registration.answers[i] || '',
        }));

        db.run(
          `INSERT INTO registrations (event_id, name, email, status, answers, token)
           VALUES (?, ?, ?, ?, ?, ?)`,
          eventId,
          registration.name,
          registration.email,
          registration.status,
          JSON.stringify(answers),
          require('crypto').randomBytes(16).toString('base64url')
        );
      });
    });
  });

  console.log('\n  Demo data ready.');
  console.log(`  sign in with  ${DEMO_EMAIL}  /  ${DEMO_PASSWORD}`);
  console.log('  public pages  /events/product-design-meetup-12');
  console.log('                /events/community-hack-night   (capacity 3 — try the waitlist)\n');
}

seed();
