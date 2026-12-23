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

export function appendTrackingLine(message, transactionNo, environment = process.env) {
  const secret = String(environment.TRACKING_CODE_SECRET ?? '').trim();
  const customerAppUrl = String(environment.CUSTOMER_APP_URL ?? '').trim().replace(/\/+$/, '');
  const nota = normalizeTrackingNota(transactionNo);

  if (!message || !nota || nota === '-') return message;
  if (!secret || !customerAppUrl) {
    console.warn('Baris lacak nota dilewati: TRACKING_CODE_SECRET atau CUSTOMER_APP_URL belum diisi.');
    return message;
  }

  const accessCode = deriveTrackingAccessCode(secret, nota);
  return `${message}\n\n📦 Lacak Pesanan\n${customerAppUrl}/${encodeURIComponent(nota)} · Kode ${accessCode}`;
}
