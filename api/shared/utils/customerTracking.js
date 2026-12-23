import crypto from 'node:crypto';

const MAX_NOTA_LENGTH = 40;
const ACCESS_CODE_DIGITS = 4;

// Harus sama dengan normalizeNota di cleanox-customer, kalau tidak kode yang dihitung berbeda.
export function normalizeTrackingNota(nota) {
  return String(nota ?? '').trim().toUpperCase().slice(0, MAX_NOTA_LENGTH);
}

// Harus sama persis dengan deriveAccessCode di cleanox-customer/server/accessCode.js.
export function deriveTrackingAccessCode(secret, nota) {
  const digest = crypto.createHmac('sha256', secret).update(`code:${nota}`).digest();
  return String(digest.readUInt32BE(0) % 10 ** ACCESS_CODE_DIGITS).padStart(ACCESS_CODE_DIGITS, '0');
}

// String kosong bila nota atau konfigurasi tidak ada. Browser tidak boleh menghitung sendiri (secret ada di server).
export function buildTrackingLine(transactionNo, environment = process.env) {
  const secret = String(environment.TRACKING_CODE_SECRET ?? '').trim();
  const customerAppUrl = String(environment.CUSTOMER_APP_URL ?? '').trim().replace(/\/+$/, '');
  const nota = normalizeTrackingNota(transactionNo);

  if (!nota || nota === '-') return '';
  if (!secret || !customerAppUrl) {
    console.warn('Baris lacak nota dilewati: TRACKING_CODE_SECRET atau CUSTOMER_APP_URL belum diisi.');
    return '';
  }

  const accessCode = deriveTrackingAccessCode(secret, nota);
  return `📦 Lacak Pesanan\n${customerAppUrl}/${encodeURIComponent(nota)} · Kode ${accessCode}`;
}

export function appendTrackingLine(message, transactionNo, environment = process.env) {
  if (!message) return message;
  const trackingLine = buildTrackingLine(transactionNo, environment);
  return trackingLine ? `${message}\n\n${trackingLine}` : message;
}
