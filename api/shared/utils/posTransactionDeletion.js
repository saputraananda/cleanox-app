import { PosPaymentError, voidPosPayment } from './posPayments.js';

const REASON_MAX_LENGTH = 500;

const assertRule = (condition, message, status = 400) => {
  if (!condition) throw new PosPaymentError(message, status);
};

async function lockDeletableNota(connection, transactionId) {
  const [[transaction]] = await connection.query(
    `SELECT * FROM tr_transactions WHERE id = ? FOR UPDATE`,
    [transactionId]
  );
  assertRule(transaction, 'Transaksi POS tidak ditemukan', 404);
  assertRule(!transaction.customer_bundle_id, 'Nota paket bundle tidak bisa dihapus', 409);
  return transaction;
}

/** Isi nota pada saat dicatat; inilah satu-satunya yang tersisa setelah nota dihapus. */
async function buildNotaSnapshot(connection, transaction) {
  const select = async (sql) => (await connection.query(sql, [transaction.id]))[0];
  return JSON.stringify({
    transaction,
    items: await select(
      `SELECT i.*, s.name AS service_name FROM tr_transaction_items i
       LEFT JOIN mst_services s ON s.id = i.service_id WHERE i.transaction_id = ?`
    ),
    payments: await select(
      `SELECT p.*, m.name AS method_name FROM tr_transaction_payments p
       LEFT JOIN mst_payment_method m ON m.id = p.payment_method_id WHERE p.transaction_id = ?`
    ),
    assignments: await select(`SELECT * FROM tr_worker_assignments WHERE transaction_id = ?`),
    photos: await select(
      `SELECT p.* FROM tr_worker_assignment_photos p
       INNER JOIN tr_worker_assignments a ON a.id = p.assignment_id WHERE a.transaction_id = ?`
    ),
    tracking: await select(`SELECT * FROM tr_tracking WHERE transaction_id = ?`),
  });
}

const deleteNota = (connection, transactionId) =>
  connection.query(`DELETE FROM tr_transactions WHERE id = ?`, [transactionId]);

/**
 * Nota yang belum pernah dibayar langsung dihapus; yang pernah punya pembayaran (termasuk yang sudah
 * dibatalkan) menunggu approval. Harus dipanggil di dalam transaksi database.
 */
export async function requestTransactionDeletion(connection, { transactionId, reason, actor }) {
  const deleteReason = String(reason ?? '').trim();
  assertRule(deleteReason, 'Alasan hapus wajib diisi');
  assertRule(deleteReason.length <= REASON_MAX_LENGTH, `Alasan hapus maksimal ${REASON_MAX_LENGTH} karakter`);

  const transaction = await lockDeletableNota(connection, transactionId);
  const [[pending]] = await connection.query(
    `SELECT id FROM tr_transaction_deletions WHERE transaction_id = ? AND status = 'Pending' FOR UPDATE`,
    [transactionId]
  );
  assertRule(!pending, 'Nota ini sudah menunggu approval hapus', 409);

  const [[payments]] = await connection.query(
    `SELECT COUNT(*) AS total FROM tr_transaction_payments WHERE transaction_id = ?`,
    [transactionId]
  );
  const needsApproval = Number(payments.total) > 0;

  await connection.query(`INSERT INTO tr_transaction_deletions SET ?`, [
    {
      transaction_id: transaction.id,
      transaction_no: transaction.transaction_no,
      customer_name: transaction.customer_name,
      final_amount: transaction.final_amount || 0,
      paid_amount: transaction.paid_amount || 0,
      reason: deleteReason,
      status: needsApproval ? 'Pending' : 'Deleted',
      requested_by: actor.id,
      requested_by_name: actor.name,
      snapshot: await buildNotaSnapshot(connection, transaction),
    },
  ]);

  if (!needsApproval) await deleteNota(connection, transaction.id);
  return { needsApproval };
}

/** Keputusan dari superapp. Harus dipanggil di dalam transaksi database. */
export async function decideTransactionDeletion(connection, { deletionId, approve, deciderName, note }) {
  const decider = String(deciderName ?? '').trim();
  assertRule(decider, 'Nama penyetuju wajib diisi');
  const decisionNote = String(note ?? '').trim().slice(0, REASON_MAX_LENGTH) || null;

  const [[deletion]] = await connection.query(
    `SELECT * FROM tr_transaction_deletions WHERE id = ? FOR UPDATE`,
    [deletionId]
  );
  assertRule(deletion, 'Pengajuan hapus tidak ditemukan', 404);
  assertRule(deletion.status === 'Pending', 'Pengajuan ini sudah diputuskan', 409);

  const changes = {
    status: approve ? 'Approved' : 'Rejected',
    decided_by_name: decider,
    decided_at: new Date(),
    decision_note: decisionNote,
  };

  if (approve) {
    const transaction = await lockDeletableNota(connection, deletion.transaction_id);
    changes.snapshot = await buildNotaSnapshot(connection, transaction);

    // Saldo member paling akhir: pengembaliannya ada di database lain dan tidak ikut rollback.
    const [activePayments] = await connection.query(
      `SELECT id FROM tr_transaction_payments
       WHERE transaction_id = ? AND voided_at IS NULL
       ORDER BY (mywaschen_debit_id IS NOT NULL), id`,
      [transaction.id]
    );
    for (const payment of activePayments) {
      await voidPosPayment(connection, {
        transactionId: transaction.id,
        paymentId: payment.id,
        reason: `Hapus nota disetujui ${decider}`,
        actorId: deletion.requested_by,
      });
    }
    await deleteNota(connection, transaction.id);
  }

  await connection.query(`UPDATE tr_transaction_deletions SET ? WHERE id = ?`, [changes, deletion.id]);
  return { status: changes.status };
}
