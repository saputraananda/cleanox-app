export function compactPhoneNumber(input) {
  return String(input || '').replace(/[\s\-.()]/g, '');
}

/** Awalan 8 tanpa 0/62/+ bisa nomor Indonesia atau luar negeri, jadi penginput yang memutuskan. */
export function needsCountryConfirmation(input) {
  return /^8\d+$/.test(compactPhoneNumber(input));
}
