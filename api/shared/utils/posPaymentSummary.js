export const PAYMENT_KIND_DP = 'dp';
export const PAYMENT_KIND_SETTLEMENT = 'pelunasan';
export const PAYMENT_STATUS_DP = 'dp';

function toMoney(value) {
  return Number(Number(value || 0).toFixed(2));
}

/**
 * Hitung ulang ringkasan pembayaran di tr_transactions dari baris tr_transaction_payments yang aktif:
 * paid_amount, payment_status (belum_lunas | dp | lunas), payment_settled_date (tanggal pembayaran terakhir),
 * dan payment_method_id (metode pembayaran terbaru). Harus dipanggil di dalam transaksi database.
 */
export async function syncPosPaymentSummary(connection, transactionId) {
  const [[transaction]] = await connection.query(
    `SELECT id, final_amount, payment_status, payment_method_id,
            DATE_FORMAT(payment_settled_date, '%Y-%m-%d') AS payment_settled_date
     FROM tr_transactions
     WHERE id = ?
     FOR UPDATE`,
    [transactionId]
  );
  if (!transaction) return null;

  const [allPayments] = await connection.query(
    `SELECT payment_method_id, amount, voided_at, DATE_FORMAT(paid_date, '%Y-%m-%d') AS paid_date
     FROM tr_transaction_payments
     WHERE transaction_id = ?
     ORDER BY paid_date ASC, id ASC`,
    [transactionId]
  );
  const payments = allPayments.filter((payment) => !payment.voided_at);

  const finalAmount = toMoney(transaction.final_amount);
  const currentStatus = String(transaction.payment_status || 'belum_lunas');

  // Pengaman data lama: nota lunas ber-nominal yang tidak pernah punya baris pembayaran tidak diubah.
  if (allPayments.length === 0 && currentStatus === 'lunas' && finalAmount > 0) {
    return { paidAmount: 0, paymentStatus: currentStatus, remainingAmount: 0, finalAmount };
  }

  const paidAmount = toMoney(payments.reduce((sum, payment) => sum + Number(payment.amount), 0));

  let nextStatus;
  if (finalAmount <= 0) {
    // Nota Rp 0 (Collaboration atau paket penuh): lunas bila sudah dicatat atau memang sudah lunas.
    nextStatus = payments.length > 0 || currentStatus === 'lunas' ? 'lunas' : 'belum_lunas';
  } else if (paidAmount <= 0) {
    nextStatus = 'belum_lunas';
  } else if (paidAmount < finalAmount) {
    nextStatus = PAYMENT_STATUS_DP;
  } else {
    nextStatus = 'lunas';
  }

  const latestPayment = payments.at(-1) || null;
  let nextSettledDate = null;
  if (latestPayment) {
    nextSettledDate = latestPayment.paid_date;
  } else if (nextStatus === 'lunas') {
    nextSettledDate = transaction.payment_settled_date;
  }
  const nextMethodId = latestPayment
    ? Number(latestPayment.payment_method_id)
    : transaction.payment_method_id;

  await connection.query(
    `UPDATE tr_transactions
     SET paid_amount = ?,
         payment_status = ?,
         payment_settled_date = ?,
         payment_method_id = ?,
         updated_at = NOW()
     WHERE id = ?`,
    [paidAmount, nextStatus, nextSettledDate, nextMethodId, transactionId]
  );

  return {
    paidAmount,
    paymentStatus: nextStatus,
    remainingAmount: toMoney(Math.max(0, finalAmount - paidAmount)),
    finalAmount,
  };
}
