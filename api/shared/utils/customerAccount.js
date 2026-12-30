import { normalizePhoneNumber } from './normalizePhoneNumber.js';

const GOOGLE_SUB_PATTERN = /^\d{1,64}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+$/;
const PHONE_PATTERN = /^0\d{8,13}$/;
// tanpa "@" supaya username tidak pernah bertabrakan dengan email saat masuk
const USERNAME_PATTERN = /^[a-z0-9._]{4,30}$/;
const PASSWORD_HASH_PATTERN = /^scrypt\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{86}$/;
const MAX_TEXT_LENGTH = 255;
const MIN_NAME_LENGTH = 3;
const MIN_ADDRESS_LENGTH = 10;
const MAX_ADDRESS_LENGTH = 1000;

const trimmedText = (value) => (typeof value === 'string' ? value.trim() : '');

/** Setiap akun punya username dan password; akun yang didaftarkan lewat Google juga membawa google_sub. */
function parseIdentity(body, email) {
  const username = trimmedText(body?.username).toLowerCase();
  const password_hash = trimmedText(body?.password_hash);
  if (!USERNAME_PATTERN.test(username)) return { error: 'Username 4 sampai 30 karakter: huruf, angka, titik, atau garis bawah' };
  if (!PASSWORD_HASH_PATTERN.test(password_hash)) return { error: 'Data password tidak sah' };

  const loginEmail = email.toLowerCase();
  const identity = { username, email: loginEmail, login_email: loginEmail, password_hash };
  if (body.google_sub === undefined) return { identity };

  const google_sub = trimmedText(body.google_sub);
  return GOOGLE_SUB_PATTERN.test(google_sub) ? { identity: { ...identity, google_sub } } : { error: 'Data akun Google tidak sah' };
}

/** Mengembalikan { account } bila sah, atau { error } berisi pesan untuk pelanggan. */
export function parseCustomerAccountInput(body) {
  const email = trimmedText(body?.email);
  const name = trimmedText(body?.name);
  const phone = normalizePhoneNumber(trimmedText(body?.phone));
  const address = trimmedText(body?.address);

  if (!EMAIL_PATTERN.test(email) || email.length > MAX_TEXT_LENGTH) return { error: 'Email tidak sah' };
  const { identity, error } = parseIdentity(body, email);
  if (error) return { error };
  if (name.length < MIN_NAME_LENGTH || name.length > MAX_TEXT_LENGTH) return { error: 'Nama wajib diisi minimal 3 karakter' };
  if (!PHONE_PATTERN.test(phone || '')) return { error: 'Nomor telepon tidak sah' };
  if (address.length < MIN_ADDRESS_LENGTH || address.length > MAX_ADDRESS_LENGTH) return { error: 'Alamat wajib diisi 10 sampai 1000 karakter' };

  return { account: { ...identity, name, phone, address } };
}
