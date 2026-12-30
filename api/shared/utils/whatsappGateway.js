const SEND_TIMEOUT_MS = 15000;

/**
 * Normalisasi nomor HP atau group JID ke format WhatsApp Gateway.
 * Jika berakhiran @g.us, dipertahankan sebagai group JID.
 * Jika nomor biasa, dikonversi ke format 62xxx.
 */
export function formatWaRecipient(to) {
  if (!to) return null;
  const toStr = String(to).trim();
  if (toStr.endsWith('@g.us')) {
    return toStr;
  }
  // Hapus semua karakter selain angka
  let clean = toStr.replace(/\D/g, '');
  if (clean.startsWith('0')) {
    clean = '62' + clean.slice(1);
  }
  if (!clean.startsWith('62')) {
    clean = '62' + clean;
  }
  return clean;
}

// satu kali kirim, tanpa ulang: pemakainya menunggu jawaban dan bisa meminta kirim ulang
export async function sendWhatsAppMessage(to, message) {
  const gatewayUrl = (process.env.ALORA_WA_URL || '').replace(/\/$/, '');
  if (!gatewayUrl) return false;
  try {
    const response = await fetch(`${gatewayUrl}/api/send-message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session: process.env.ALORA_WA_CLEANOX_SESSION || 'cleanox', to: formatWaRecipient(to), message }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    return response.ok;
  } catch (error) {
    console.error('[whatsappGateway]', error.message);
    return false;
  }
}
