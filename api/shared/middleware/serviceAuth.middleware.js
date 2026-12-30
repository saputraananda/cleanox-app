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

const SLIP_GAJI_KEY_VARIABLES = { current: 'CLEANOX_SERVICE_KEY_CURRENT', next: 'CLEANOX_SERVICE_KEY_NEXT' };
// Kunci foto dipisah dari kunci slip gaji: kebocoran di cleanox-customer tidak boleh membuka rute slip gaji.
const PHOTO_KEY_VARIABLES = { current: 'CLEANOX_PHOTO_SERVICE_KEY_CURRENT', next: 'CLEANOX_PHOTO_SERVICE_KEY_NEXT' };

// Kunci yang kosong atau terlalu pendek dianggap tidak ada.
export function readServiceKeysFromEnvironment(environment = process.env, keyVariables = SLIP_GAJI_KEY_VARIABLES) {
  const readKey = (name) => {
    const value = String(environment[name] || '').trim();
    return value.length >= MIN_SERVICE_KEY_LENGTH ? value : null;
  };
  return {
    current: readKey(keyVariables.current),
    next: readKey(keyVariables.next),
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
export const createServiceSignatureGuard = ({ keyVariables, notConfiguredMessage }) => (req, res, next) => {
  const keys = readServiceKeysFromEnvironment(process.env, keyVariables);
  if (!keys.current) {
    console.error(`[service-auth] ${keyVariables.current} kosong atau kurang dari ${MIN_SERVICE_KEY_LENGTH} karakter`);
    return res.status(503).json({ message: notConfiguredMessage });
  }

  const result = verifyServiceSignature({ headers: req.headers, method: req.method, path: req.originalUrl, keys });
  if (!result.ok) {
    console.warn(`[service-auth] ditolak: ${result.reason} ${req.method} ${req.originalUrl} ip=${req.ip}`);
    return res.status(401).json({ message: DENIED_MESSAGE });
  }

  req.serviceContentSha256 = result.contentSha256;
  return next();
};

export const requireServiceSignature = createServiceSignatureGuard({
  keyVariables: SLIP_GAJI_KEY_VARIABLES,
  notConfiguredMessage: 'Layanan slip gaji belum dikonfigurasi',
});

export const requirePhotoServiceSignature = createServiceSignatureGuard({
  keyVariables: PHOTO_KEY_VARIABLES,
  notConfiguredMessage: 'Layanan foto belum dikonfigurasi',
});

// Kunci akun pelanggan dipisah: ini satu-satunya kunci cleanox-customer yang boleh menulis data.
export const requireAccountServiceSignature = createServiceSignatureGuard({
  keyVariables: { current: 'CLEANOX_ACCOUNT_SERVICE_KEY_CURRENT', next: 'CLEANOX_ACCOUNT_SERVICE_KEY_NEXT' },
  notConfiguredMessage: 'Layanan akun pelanggan belum dikonfigurasi',
});
