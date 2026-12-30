import path from 'path';
import cleanoxPool from '../../shared/db/cleanox.js';

const FILE_URL_BASE = '/api/external/payment-proofs';

export const listPaymentProofsByNota = async (req, res) => {
  const transactionNo = String(req.query.nota || '').trim();
  if (!transactionNo) {
    return res.status(400).json({ message: 'Parameter nota wajib diisi' });
  }

  try {
    const [[transaction]] = await cleanoxPool.query(
      `SELECT id, transaction_no FROM tr_transactions WHERE transaction_no = ?`,
      [transactionNo]
    );
    if (!transaction) {
      return res.status(404).json({ message: 'Nota tidak ditemukan' });
    }

    const [rows] = await cleanoxPool.query(
      `SELECT pr.id, pr.payment_id, pr.photo_file, pr.created_at, p.amount, p.voided_at,
              DATE_FORMAT(p.paid_date, '%Y-%m-%d') AS paid_date,
              COALESCE(pm.label, pm.name) AS method
       FROM tr_transaction_payment_proofs pr
       LEFT JOIN tr_transaction_payments p ON p.id = pr.payment_id
       LEFT JOIN mst_payment_method pm ON pm.id = p.payment_method_id
       WHERE pr.transaction_id = ?
       ORDER BY pr.sort_order, pr.id`,
      [transaction.id]
    );

    return res.json({
      transaction_no: transaction.transaction_no,
      proofs: rows.map((row) => ({
        id: row.id,
        payment_id: row.payment_id,
        amount: row.amount == null ? null : Number(row.amount),
        paid_date: row.paid_date,
        method: row.method,
        voided: Boolean(row.voided_at),
        created_at: row.created_at,
        file_url: `${FILE_URL_BASE}/${path.basename(String(row.photo_file))}`,
      })),
    });
  } catch (error) {
    console.error('[externalPaymentProofs]', error.message);
    return res.status(500).json({ message: 'Gagal memuat bukti pembayaran' });
  }
};
