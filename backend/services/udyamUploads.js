const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

// Pre-booking Udyam certificate uploads: the booking request itself stays small
// (a 32-char reference) so slow or in-app-browser mobile connections cannot
// abort a multi-megabyte multipart checkout. Files expire after 24 hours.
const root = process.env.UDYAM_UPLOAD_DIR || path.join(__dirname, '..', 'private', 'udyam-uploads');
const EXT = { 'application/pdf': '.pdf', 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp' };

function ok(id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) {
    throw Object.assign(new Error('Certificate reference is invalid.'), { statusCode: 400 });
  }
  return id;
}

async function sweep(dir) {
  let entries = [];
  try { entries = await fs.readdir(dir); } catch { return; }
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  for (const name of entries) {
    try {
      const st = await fs.stat(path.join(dir, name));
      if (st.mtimeMs < cutoff) await fs.rm(path.join(dir, name), { force: true, recursive: true });
    } catch {}
  }
}

function validateFile(file) {
  const b = file.buffer;
  let mime = '';
  if (b.subarray(0, 5).toString() === '%PDF-') mime = 'application/pdf';
  else if (b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) mime = 'image/png';
  else if (b[0] === 255 && b[1] === 216) mime = 'image/jpeg';
  else if (b.subarray(0, 4).toString() === 'RIFF') mime = 'image/webp';
  if (!mime || b.length > 2 * 1024 * 1024) {
    throw Object.assign(new Error('Upload a PDF, PNG, JPEG or WebP file up to 2 MB.'), { statusCode: 400 });
  }
  const name = String(file.originalname || 'attachment').replace(/[\x00-\x1f\x7f/\\]/g, '_').slice(0, 180) || 'attachment.pdf';
  return { name, mime, size: b.length };
}

async function save(orgId, file) {
  const info = validateFile(file);
  const dir = path.join(root, String(orgId));
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  sweep(dir);
  const id = crypto.randomBytes(16).toString('hex');
  const ext = EXT[info.mime] || '.bin';
  await fs.writeFile(path.join(dir, id + ext), file.buffer, { mode: 0o600, flag: 'wx' });
  await fs.writeFile(path.join(dir, id + '.json'), JSON.stringify({ ...info, id, ext }), { mode: 0o600, flag: 'wx' });
  return { id, name: info.name, size: info.size };
}

async function read(orgId, id) {
  ok(id);
  const dir = path.join(root, String(orgId));
  let meta;
  try {
    meta = JSON.parse(await fs.readFile(path.join(dir, id + '.json'), 'utf8'));
  } catch {
    throw Object.assign(new Error('Certificate upload expired. Choose the certificate file again.'), { statusCode: 400 });
  }
  const buffer = await fs.readFile(path.join(dir, meta.id + (meta.ext || '.bin'))).catch(() => {
    throw Object.assign(new Error('Certificate upload expired. Choose the certificate file again.'), { statusCode: 400 });
  });
  return { name: meta.name, mime: meta.mime, size: meta.size, buffer };
}

async function remove(orgId, id) {
  try {
    ok(id);
    const dir = path.join(root, String(orgId));
    await fs.rm(path.join(dir, id + '.json'), { force: true });
    for (const ext of Object.values(EXT)) await fs.rm(path.join(dir, id + ext), { force: true });
  } catch {}
}

module.exports = { save, read, remove };
