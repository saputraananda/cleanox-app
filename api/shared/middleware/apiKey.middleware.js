import crypto from 'crypto';
import { sha256Hex } from './serviceAuth.middleware.js';

const MIN_API_KEY_LENGTH = 32;

// Dibandingkan lewat hash supaya panjangnya sama dan waktunya tidak membocorkan kunci.
const isSameKey = (given, expected) =>
  crypto.timingSafeEqual(Buffer.from(sha256Hex(given)), Buffer.from(sha256Hex(expected)));

export function requirePaymentProofApiKey(req, res, next) {
  const expectedKey = String(process.env.PAYMENT_PROOF_API_KEY || '').trim();
  if (expectedKey.length < MIN_API_KEY_LENGTH) {
    console.error(`[api-key] PAYMENT_PROOF_API_KEY kosong atau kurang dari ${MIN_API_KEY_LENGTH} karakter`);
    return res.status(503).json({ message: 'Layanan bukti pembayaran belum dikonfigurasi' });
  }

  const [scheme, givenKey] = String(req.headers.authorization || '').split(' ');
  if (scheme !== 'Bearer' || !givenKey || !isSameKey(givenKey, expectedKey)) {
    console.warn(`[api-key] ditolak: ${req.method} ${req.originalUrl} ip=${req.ip}`);
    return res.status(401).json({ message: 'Akses ditolak' });
  }
  return next();
}
