// Aturan Library Video Alora Academy (salinan dari backend-superapp/controllers/academy/utils/academyLibrary.js, tanpa validasi admin):
// kalau aturan berubah, ubah ketiga salinan bersamaan.

export const embedUrl = (fileId) => `https://drive.google.com/file/d/${fileId}/preview`;

/** Tombol selesai boleh aktif bila sudah mulai dan durasi video sudah lewat. Waktu dalam milidetik. */
export function canFinish(startedAtMs, durationSeconds, nowMs) {
  return Number.isFinite(startedAtMs) && nowMs - startedAtMs >= durationSeconds * 1000;
}

/** Sisa detik sebelum tombol selesai aktif (0 bila sudah boleh). */
export const remainingSeconds = (startedAtMs, durationSeconds, nowMs) =>
  Math.max(0, Math.ceil((startedAtMs + durationSeconds * 1000 - nowMs) / 1000));
