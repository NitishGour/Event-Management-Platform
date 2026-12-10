'use strict';

/**
 * Mailer.
 *
 * Transport selection is automatic:
 *   - If SMTP_HOST is set, mail is sent through that SMTP server. Any provider
 *     works (Gmail SMTP, Mailtrap, Resend, SendGrid, ...) — see .env.example.
 *   - If SMTP_HOST is empty (the default) we fall back to nodemailer's
 *     `jsonTransport`, which renders the full message and logs it to the
 *     terminal instead of sending it. Registration confirmations therefore
 *     "work" out of the box with zero configuration, which makes the app easy
 *     to demo in a sandbox.
 *
 * Delivery never blocks the HTTP response: sendMail is fire-and-forget and
 * failures are logged rather than thrown.
 */

const nodemailer = require('nodemailer');

const FROM = process.env.MAIL_FROM || 'Event Platform <no-reply@eventplatform.test>';

function buildTransport() {
  if (process.env.SMTP_HOST) {
    return {
      live: true,
      transporter: nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT || 587),
        secure: String(process.env.SMTP_SECURE).toLowerCase() === 'true',
        auth: process.env.SMTP_USER
          ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
          : undefined,
      }),
    };
  }
  return { live: false, transporter: nodemailer.createTransport({ jsonTransport: true }) };
}

const { live, transporter } = buildTransport();
const APP_URL = (process.env.APP_URL || 'http://localhost:3000').replace(/\/+$/, '');

/** Wrap the shared HTML shell around a message body. */
function layout(heading, bodyHtml) {
  return `<!doctype html>
<html><body style="margin:0;background:#f1f5f9;padding:32px 12px;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#0f172a">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
    <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:14px;overflow:hidden;border:1px solid #e2e8f0">
      <tr><td style="padding:22px 28px;background:#4f46e5;color:#fff;font-weight:700;font-size:16px">Event Platform</td></tr>
      <tr><td style="padding:28px">
        <h1 style="margin:0 0 14px;font-size:20px;line-height:1.3">${heading}</h1>
        ${bodyHtml}
      </td></tr>
      <tr><td style="padding:16px 28px;background:#f8fafc;color:#64748b;font-size:12px">
        Sent by Event Platform &middot; <a href="${APP_URL}" style="color:#4f46e5">${APP_URL}</a>
      </td></tr>
    </table>
  </td></tr></table>
</body></html>`;
}

async function sendMail({ to, subject, html, text }) {
  try {
    const info = await transporter.sendMail({ from: FROM, to, subject, html, text });
    if (live) {
      console.log(`[mail] sent "${subject}" -> ${to}`);
    } else {
      console.log(
        `\n[mail] SMTP not configured - message rendered but NOT sent.` +
          `\n       to:      ${to}\n       subject: ${subject}` +
          `\n       (set SMTP_HOST in .env to deliver for real)\n`
      );
    }
    return info;
  } catch (err) {
    console.error(`[mail] failed to send "${subject}" to ${to}:`, err.message);
    return null;
  }
}

/** Confirmation to the attendee (confirmed or waitlisted). */
function sendRegistrationConfirmation({ registration, event, org }) {
  const eventUrl = `${APP_URL}/events/${event.slug}`;
  const manageUrl = `${APP_URL}/registrations/${registration.token}`;
  const when = event.start_at ? new Date(event.start_at).toUTCString() : 'Date to be announced';
  const waitlisted = registration.status === 'waitlisted';

  const heading = waitlisted
    ? `You are on the waitlist for ${event.title}`
    : `You're registered for ${event.title}`;

  const body = `
    <p style="margin:0 0 16px;line-height:1.6">Hi ${registration.name},</p>
    <p style="margin:0 0 18px;line-height:1.6">
      ${
        waitlisted
          ? 'This event is currently at capacity, so we have added you to the waitlist. We will email you as soon as a seat frees up.'
          : 'Your spot is confirmed. We look forward to seeing you there.'
      }
    </p>
    <table style="width:100%;border-collapse:collapse;margin:0 0 20px;font-size:14px">
      <tr><td style="padding:8px 0;color:#64748b;width:120px">Event</td><td style="padding:8px 0">${event.title}</td></tr>
      <tr><td style="padding:8px 0;color:#64748b">When</td><td style="padding:8px 0">${when}</td></tr>
      <tr><td style="padding:8px 0;color:#64748b">Where</td><td style="padding:8px 0">${event.venue || 'Online'}</td></tr>
      <tr><td style="padding:8px 0;color:#64748b">Organiser</td><td style="padding:8px 0">${org.name}</td></tr>
      <tr><td style="padding:8px 0;color:#64748b">Status</td><td style="padding:8px 0"><strong>${waitlisted ? 'Waitlisted' : 'Confirmed'}</strong></td></tr>
    </table>
    <p style="margin:0 0 8px"><a href="${eventUrl}" style="display:inline-block;background:#4f46e5;color:#fff;text-decoration:none;padding:11px 20px;border-radius:8px;font-weight:600">View event page</a></p>
    <p style="margin:18px 0 0;font-size:13px;color:#64748b;line-height:1.6">
      Need to change something? <a href="${manageUrl}" style="color:#4f46e5">Manage or cancel your registration</a>.
    </p>`;

  return sendMail({
    to: registration.email,
    subject: waitlisted
      ? `Waitlisted: ${event.title}`
      : `Registration confirmed: ${event.title}`,
    html: layout(heading, body),
    text: `${heading}\nWhen: ${when}\nWhere: ${event.venue || 'Online'}\nManage: ${manageUrl}`,
  });
}

/** Notify the organiser that somebody registered. */
function sendOrganiserNotification({ registration, event, org, confirmedTotal }) {
  const capacityLine = event.capacity
    ? `${confirmedTotal} of ${event.capacity} seats filled`
    : `${confirmedTotal} registrations so far`;

  const body = `
    <p style="margin:0 0 16px;line-height:1.6">
      <strong>${registration.name}</strong> (${registration.email}) registered for
      <strong>${event.title}</strong>.
    </p>
    <p style="margin:0 0 8px;color:#64748b;font-size:14px">${capacityLine}</p>
    <p style="margin:18px 0 0"><a href="${APP_URL}/dashboard/events/${event.id}" style="display:inline-block;background:#4f46e5;color:#fff;text-decoration:none;padding:11px 20px;border-radius:8px;font-weight:600">Open dashboard</a></p>`;

  return sendMail({
    to: org.email,
    subject: `New registration: ${event.title}`,
    html: layout('New registration', body),
    text: `${registration.name} <${registration.email}> registered for ${event.title}. ${capacityLine}`,
  });
}

module.exports = {
  sendMail,
  sendRegistrationConfirmation,
  sendOrganiserNotification,
  isLive: live,
};
