'use strict';

require('dotenv').config();

const path = require('path');
const express = require('express');
const session = require('express-session');
const multer = require('multer');

const db = require('./db');
const mailer = require('./mailer');
const SqliteSessionStore = require('./session-store');
const { parseMultipart } = require('./upload');
const { flashMessages, csrfProtection, loadCurrentOrg } = require('./middleware');

const authRoutes = require('./routes/auth');
const publicRoutes = require('./routes/public');
const dashboardRoutes = require('./routes/dashboard');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';
const SESSION_SECRET = process.env.SESSION_SECRET || 'dev-secret-change-me';
const APP_URL = (process.env.APP_URL || `http://localhost:${PORT}`).replace(/\/+$/, '');

if (IS_PROD && SESSION_SECRET === 'dev-secret-change-me') {
  console.warn('[warn] SESSION_SECRET is still the default value - set it before going live.');
}

const app = express();

app.set('view engine', 'ejs');
app.set('views', path.join(ROOT, 'views'));
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.locals.appUrl = APP_URL;
app.locals.siteName = 'Event Platform';

// --- Core middleware -------------------------------------------------------
app.use('/uploads', express.static(path.join(ROOT, 'public', 'uploads'), { maxAge: '7d' }));
app.use(express.static(path.join(ROOT, 'public'), { maxAge: IS_PROD ? '1h' : 0 }));

// Multipart parsing runs before the CSRF check so `req.body` is populated for
// image-upload forms too.
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(parseMultipart);

app.use(
  session({
    name: 'ep.sid',
    secret: SESSION_SECRET,
    store: new SqliteSessionStore(),
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: IS_PROD,
      maxAge: 14 * 24 * 60 * 60 * 1000,
    },
  })
);

// Order matters: view locals (currentOrg, flashes, currentPath) must be in
// place *before* CSRF validation, because the CSRF rejection page renders the
// normal layout.
app.use(flashMessages);
app.use(loadCurrentOrg);
app.use(csrfProtection);

// --- Routes ----------------------------------------------------------------
app.use('/', authRoutes);
app.use('/', publicRoutes);
app.use('/dashboard', dashboardRoutes);

// --- 404 -------------------------------------------------------------------
app.use((req, res) => {
  res.status(404).render('errors/error', {
    title: 'Page not found',
    status: 404,
    heading: 'Page not found',
    message: `We could not find ${req.path}.`,
  });
});

// --- Errors ----------------------------------------------------------------
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const isUploadError =
    err instanceof multer.MulterError ||
    /Banner must be|Unexpected field/i.test(err.message || '');

  if (isUploadError) {
    const message =
      err.code === 'LIMIT_FILE_SIZE'
        ? 'That image is larger than 4 MB. Please choose a smaller file.'
        : err.message;
    return res.status(400).render('errors/error', {
      title: 'Upload problem',
      status: 400,
      heading: 'We could not accept that upload',
      message,
    });
  }

  console.error(err);
  res.status(500).render('errors/error', {
    title: 'Something went wrong',
    status: 500,
    heading: 'Something went wrong',
    message: IS_PROD ? 'An unexpected error occurred.' : String(err.message || err),
  });
});

// --- Boot ------------------------------------------------------------------
if (require.main === module) {
  app.listen(PORT, () => {
    console.log('');
    console.log('  Event Platform is running');
    console.log(`  url    ${APP_URL}`);
    console.log(`  db     ${db.file}`);
    console.log(`  mail   ${mailer.isLive ? 'SMTP configured' : 'console transport (not sending)'}`);
    console.log('');
  });
}

module.exports = app;
