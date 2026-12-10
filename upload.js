'use strict';

/**
 * Local file storage for event banner images.
 *
 * Uploads are written to `public/uploads` and served straight from Express's
 * static middleware, so there is no external bucket to configure. Files are
 * renamed to random hex to avoid collisions and path-traversal surprises, and
 * only real image MIME types are accepted.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');

const UPLOAD_DIR = path.join(__dirname, '..', 'public', 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const ALLOWED_TYPES = new Map([
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
]);

const MAX_BYTES = 4 * 1024 * 1024;

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const ext = ALLOWED_TYPES.get(file.mimetype) || '.bin';
    cb(null, `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_BYTES, files: 1, fields: 500 },
  fileFilter: (req, file, cb) => {
    // Banners are only accepted by the event create/update routes; any other
    // endpoint silently ignores file parts instead of writing them to disk.
    if (!req.path.startsWith('/dashboard/events')) return cb(null, false);
    if (!ALLOWED_TYPES.has(file.mimetype)) {
      return cb(new Error('Banner must be a JPG, PNG, WEBP or GIF image.'));
    }
    return cb(null, true);
  },
});

/** Express middleware: parse multipart bodies on every request. */
const parseMultipart = upload.any();

/** Public URL for an uploaded file part, or null when nothing was uploaded. */
function uploadedBannerUrl(req) {
  const file = (req.files || [])[0];
  return file ? `/uploads/${file.filename}` : null;
}

/** Delete a previously uploaded banner, ignoring any filesystem errors. */
function removeUploadedFile(publicUrl) {
  if (!publicUrl || !publicUrl.startsWith('/uploads/')) return;
  const name = path.basename(publicUrl);
  fs.promises.unlink(path.join(UPLOAD_DIR, name)).catch(() => {});
}

module.exports = { parseMultipart, uploadedBannerUrl, removeUploadedFile, UPLOAD_DIR, MAX_BYTES };
