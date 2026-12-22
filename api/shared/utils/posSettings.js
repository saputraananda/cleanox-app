export const SETTING_ALLOW_BACKDATE_PAYMENT = 'allow_backdate_payment';

/** Saklar global: tanggal pembayaran POS boleh mundur. Baris atau tabel belum ada dianggap mati. */
export async function isBackdatePaymentAllowed(connection) {
  try {
    const [rows] = await connection.query(
      'SELECT setting_value FROM mst_pos_settings WHERE setting_key = ? LIMIT 1',
      [SETTING_ALLOW_BACKDATE_PAYMENT]
    );
    return rows[0]?.setting_value === '1';
  } catch (error) {
    if (error.code === 'ER_NO_SUCH_TABLE') return false;
    throw error;
  }
}
