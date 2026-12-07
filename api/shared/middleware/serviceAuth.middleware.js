import crypto from 'crypto';

const ALLOWED_TIME_SKEW_MS = 120 * 1000;
const MIN_SERVICE_KEY_LENGTH = 32;
const SERVICE_KEY_IDS = ['current', 'next'];
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const EPOCH_MILLISECONDS_PATTERN = /^\d{10,16}$/;
const DENIED_MESSAGE = 'Akses ditolak';

export const sha256Hex = (data) => crypto.createHash('sha256').update(data).digest('hex');

// String yang ditandatangani harus identik dengan yang dibentuk klien layanan di backend-superapp.
const buildCanonicalString = ({ method, path, timestamp, contentSha256 }) =>
  [String(method).toUpperCase(), path, timestamp, contentSha256].join('\n');

export const signServiceRequest = ({ key, method, path, timestamp, contentSha256 }) =>
  crypto.createHmac('sha256', key).update(buildCanonicalString({ method, path, timestamp, contentSha256 })).digest('hex');

// Kunci yang kosong atau terlalu pendek dianggap tidak ada.
export function readServiceKeysFromEnvironment(environment = process.env) {
  const readKey = (name) => {
    const value = String(environment[name] || '').trim();
    return value.length >= MIN_SERVICE_KEY_LENGTH ? value : null;
  };
  return {
    current: readKey('CLEANOX_SERVICE_KEY_CURRENT'),
    next: readKey('CLEANOX_SERVICE_KEY_NEXT'),
  };
}

export function verifyServiceSignature({ headers, method, path, keys, now = Date.now() }) {
  const keyId = String(headers['x-service-key-id'] || '').trim();
  const key = SERVICE_KEY_IDS.includes(keyId) ? keys[keyId] : null;
  if (!key) return { ok: false, reason: 'unknown_key_id' };

  const timestamp = String(headers['x-service-timestamp'] || '').trim();
  if (!EPOCH_MILLISECONDS_PATTERN.test(timestamp)) return { ok: false, reason: 'invalid_timestamp' };
  if (Math.abs(now - Number(timestamp)) > ALLOWED_TIME_SKEW_MS) return { ok: false, reason: 'timestamp_out_of_window' };

  const contentSha256 = String(headers['x-content-sha256'] || '').trim().toLowerCase();
  if (!SHA256_HEX_PATTERN.test(contentSha256)) return { ok: false, reason: 'invalid_content_hash' };

  const signature = String(headers['x-service-signature'] || '').trim().toLowerCase();
  if (!SHA256_HEX_PATTERN.test(signature)) return { ok: false, reason: 'invalid_signature_format' };

  const expectedSignature = signServiceRequest({ key, method, path, timestamp, contentSha256 });
  const signaturesMatch = crypto.timingSafeEqual(Buffer.from(expectedSignature, 'hex'), Buffer.from(signature, 'hex'));
  return signaturesMatch ? { ok: true, contentSha256 } : { ok: false, reason: 'signature_mismatch' };
}

// Dipasang SEBELUM multer: tanda tangan harus sah sebelum isi berkas dibaca.
export function requireServiceSignature(req, res, next) {
  const keys = readServiceKeysFromEnvironment();
  if (!keys.current) {
    console.error('[service-auth] CLEANOX_SERVICE_KEY_CURRENT kosong atau kurang dari 32 karakter');
    return res.status(503).json({ message: 'Layanan slip gaji belum dikonfigurasi' });
  }

  const result = verifyServiceSignature({ headers: req.headers, method: req.method, path: req.originalUrl, keys });
  if (!result.ok) {
    console.warn(`[service-auth] ditolak: ${result.reason} ${req.method} ${req.originalUrl} ip=${req.ip}`);
    return res.status(401).json({ message: DENIED_MESSAGE });
  }

  req.serviceContentSha256 = result.contentSha256;
  return next();
}
