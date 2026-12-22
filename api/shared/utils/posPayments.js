import { activateCustomerBundleOnPaid } from './posBundle.js';
import { isCollaborationMethod, isCompensationMethod } from './posCollaborationPayment.js';
import { findComplaintForCompensation } from './posComplaints.js';
import { debitMemberBalance, refundMemberBalance } from './myWaschenBalance.js';
import {
  PAYMENT_KIND_DP,
  PAYMENT_KIND_SETTLEMENT,
  syncPosPaymentSummary,
} from './posPaymentSummary.js';
import { recalcPosTransactionMoney } from './posTransactionTotals.js';
import { syncTransactionStatusFromAssignments } from './posTransactionStatusSync.js';
import { isBackdatePaymentAllowed } from './posSettings.js';
import { todayDateStringJakarta } from './posWorkerBusy.js';

const COMPENSATION_TEXT_MAX_LENGTH = 2000;
const VOID_REASON_MAX_LENGTH = 255;
const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Kesalahan aturan pembayaran; `status` dipakai controller sebagai kode HTTP. */
export class PosPaymentError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function toMoney(value) {
  return Number(Number(value || 0).toFixed(2));
}

function assertRule(condition, message, status = 400) {
  if (!condition) throw new PosPaymentError(message, status);
}

export async function loadPaymentMethod(connection, methodId) {
  const id = Number(methodId);
  if (!id) return null;
  const [[row]] = await connection.query(
    `SELECT id, \`group\` AS method_group, code, name, label, is_active, requires_member_balance
     FROM mst_payment_method
     WHERE id = ?
     LIMIT 1`,
    [id]
  );
  return row || null;
}

async function lockTransaction(connection, transactionId) {
  const [[transaction]] = await connection.query(
    `SELECT id, status, entry_kind, customer_bundle_id, customer_id, transaction_no
     FROM tr_transactions
     WHERE id = ?
     LIMIT 1
     FOR UPDATE`,
    [transactionId]
  );
  assertRule(transaction, 'Transaksi POS tidak ditemukan', 404);
  assertRule(
    transaction.status !== 'Cancelled',
    'Transaksi yang dibatalkan tidak dapat diubah pembayarannya',
    409
  );
  return transaction;
}

async function loadActivePayments(connection, transactionId) {
  const [rows] = await connection.query(
    `SELECT p.id, p.amount, pm.\`group\` AS method_group
     FROM tr_transaction_payments p
     INNER JOIN mst_payment_method pm ON pm.id = p.payment_method_id
     WHERE p.transaction_id = ? AND p.voided_at IS NULL`,
    [transactionId]
  );
  return rows;
}

export async function insertPaymentRow(
  connection,
  { transactionId, kind, methodId, amount, paidDate, actorId = null, memberDebit = null }
) {
  const [result] = await connection.query(
    `INSERT INTO tr_transaction_payments
      (transaction_id, payment_kind, payment_method_id, amount, paid_date, created_by,
       mywaschen_customer_id, mywaschen_debit_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      transactionId,
      kind,
      methodId,
      toMoney(amount),
      paidDate,
      actorId,
      memberDebit?.customerId ?? null,
      memberDebit?.debitId ?? null,
    ]
  );
  return result.insertId;
}

function readCompensationText(label, value) {
  const text = String(value ?? '').trim();
  assertRule(text, `${label} Compensation wajib diisi`);
  assertRule(
    text.length <= COMPENSATION_TEXT_MAX_LENGTH,
    `${label} Compensation maksimal ${COMPENSATION_TEXT_MAX_LENGTH} karakter`
  );
  return text;
}

/** Komplain yang dipilih untuk Compensation: dibaca ulang dari sumbernya, nilai dari klien tidak dipercaya. */
async function requireComplaint(complaintId) {
  assertRule(complaintId, 'Komplain wajib dipilih untuk Compensation');
  let complaint;
  try {
    complaint = await findComplaintForCompensation(complaintId);
  } catch (error) {
    console.error('[posPayments/findComplaint]', error.message);
    throw new PosPaymentError('Data komplain tidak dapat diakses', 502);
  }
  assertRule(complaint, 'Komplain tidak ditemukan atau sudah diarsipkan');
  return complaint;
}

/** Potong saldo Member MyWaschen milik customer yang terhubung ke nota ini. */
async function debitMyWaschenForPayment(connection, { transaction, amount, actorId }) {
  const [[customer]] = await connection.query(
    `SELECT mywaschen_customer_id FROM mst_customers WHERE id = ? LIMIT 1`,
    [transaction.customer_id]
  );
  assertRule(
    customer?.mywaschen_customer_id,
    'Hubungkan customer ke MyWaschen di halaman Customer terlebih dahulu',
    409
  );
  const customerId = Number(customer.mywaschen_customer_id);
  const transactionNo = transaction.transaction_no;
  let debit;
  try {
    debit = await debitMemberBalance({ customerId, amount, transactionNo, actorId });
  } catch (error) {
    console.error('[posPayments/debitMyWaschen]', error.message);
    throw new PosPaymentError('Saldo MyWaschen tidak dapat diakses', 502);
  }
  assertRule(
    debit.debitId,
    `Saldo MyWaschen tidak cukup (tersedia Rp ${debit.available.toLocaleString('id-ID')})`,
    409
  );
  return { customerId, debitId: debit.debitId, amount, transactionNo };
}

/**
 * Catat satu pembayaran (DP atau pelunasan). Harus dipanggil di dalam transaksi database;
 * melempar PosPaymentError bila melanggar aturan (pemanggil wajib rollback).
 */
export async function addPosPayment(
  connection,
  {
    transactionId,
    kind,
    methodId,
    amount,
    paidDate,
    actorId = null,
    compensationReason,
    compensationChronology,
    complaintId,
  }
) {
  const transaction = await lockTransaction(connection, transactionId);

  assertRule([PAYMENT_KIND_DP, PAYMENT_KIND_SETTLEMENT].includes(kind), 'Jenis pembayaran tidak valid');
  const method = await loadPaymentMethod(connection, methodId);
  assertRule(method && Number(method.is_active), 'Metode pembayaran tidak valid atau nonaktif');

  const today = todayDateStringJakarta();
  const resolvedPaidDate = paidDate || today;
  assertRule(
    DATE_KEY_PATTERN.test(resolvedPaidDate) && resolvedPaidDate <= today,
    'Tanggal pembayaran tidak valid atau di masa depan'
  );
  assertRule(
    resolvedPaidDate === today || (await isBackdatePaymentAllowed(connection)),
    'Tanggal pembayaran harus hari ini. Backdate sedang dinonaktifkan'
  );

  const isCollaboration = isCollaborationMethod(method);
  const isCompensation = isCompensationMethod(method);
  const isExclusiveMethod = isCollaboration || isCompensation;
  const isBundlePurchase = String(transaction.entry_kind || '') === 'bundle_purchase';
  const activePayments = await loadActivePayments(connection, transactionId);

  assertRule(
    !activePayments.some((payment) => isCollaborationMethod(payment) || isCompensationMethod(payment)),
    'Batalkan pembayaran Compensation atau Collaboration terlebih dahulu',
    409
  );
  assertRule(
    !(isExclusiveMethod && activePayments.length > 0),
    'Collaboration dan Compensation hanya dapat menjadi pembayaran tunggal; batalkan pembayaran lain terlebih dahulu',
    409
  );
  assertRule(
    !(isExclusiveMethod && kind === PAYMENT_KIND_DP),
    'DP tidak berlaku untuk Collaboration atau Compensation'
  );
  assertRule(
    !(isBundlePurchase && (kind === PAYMENT_KIND_DP || isCompensation)),
    'DP dan Compensation tidak berlaku untuk pembelian paket'
  );

  let nextCompensationReason = null;
  let nextCompensationChronology = null;
  let complaint = null;
  if (isCompensation) {
    nextCompensationReason = readCompensationText('Alasan', compensationReason);
    nextCompensationChronology = readCompensationText('Kronologi', compensationChronology);
    complaint = await requireComplaint(complaintId);
  }

  // Compensation dan Collaboration mengubah total, jadi metodenya dipasang dulu sebelum hitung ulang.
  if (isExclusiveMethod) {
    await connection.query(
      `UPDATE tr_transactions
       SET payment_method_id = ?, compensation_reason = ?, compensation_chronology = ?,
           compensation_complaint_id = ?, compensation_complaint_nota = ?,
           compensation_complaint_name = ?, compensation_complaint_outlet = ?,
           updated_by = ?, updated_at = NOW()
       WHERE id = ?`,
      [
        method.id,
        nextCompensationReason,
        nextCompensationChronology,
        complaint?.id ?? null,
        complaint?.nota ?? null,
        complaint?.name ?? null,
        complaint?.outlet ?? null,
        actorId,
        transactionId,
      ]
    );
  }
  const totals = await recalcPosTransactionMoney(connection, transactionId, {
    actorId,
    syncPayments: false,
  });

  const paidSoFar = toMoney(activePayments.reduce((sum, payment) => sum + Number(payment.amount), 0));
  const remaining = toMoney(Math.max(0, totals.finalAmount - paidSoFar));

  let paymentAmount;
  if (isCollaboration) {
    paymentAmount = 0;
  } else if (kind === PAYMENT_KIND_DP) {
    paymentAmount = toMoney(amount);
    assertRule(
      Number.isFinite(paymentAmount) && paymentAmount > 0 && paymentAmount < remaining,
      'Nominal DP harus lebih dari 0 dan lebih kecil dari sisa tagihan'
    );
  } else {
    assertRule(
      !totals.pricingPending,
      'Pelunasan belum bisa dicatat karena total harga belum final',
      409
    );
    paymentAmount = isCompensation ? totals.finalAmount : remaining;
    assertRule(paymentAmount > 0, 'Tidak ada sisa tagihan untuk dilunasi', 409);
  }

  const isMemberBalance = Number(method.requires_member_balance) === 1;
  if (!isCollaboration && !isMemberBalance) {
    const [[draftProofs]] = await connection.query(
      `SELECT COUNT(*) AS total FROM tr_transaction_payment_proofs
       WHERE transaction_id = ? AND payment_id IS NULL`,
      [transactionId]
    );
    assertRule(
      Number(draftProofs.total) >= 1,
      'Unggah bukti pembayaran terlebih dahulu sebelum mencatat pembayaran'
    );
  }

  const memberDebit = isMemberBalance
    ? await debitMyWaschenForPayment(connection, { transaction, amount: paymentAmount, actorId })
    : null;
  try {
    const paymentId = await insertPaymentRow(connection, {
      transactionId,
      kind,
      methodId: method.id,
      amount: paymentAmount,
      paidDate: resolvedPaidDate,
      actorId,
      memberDebit,
    });
    await connection.query(
      `UPDATE tr_transaction_payment_proofs
       SET payment_id = ?
       WHERE transaction_id = ? AND payment_id IS NULL`,
      [paymentId, transactionId]
    );

    const summary = await syncPosPaymentSummary(connection, transactionId);

    if (isBundlePurchase && summary.paymentStatus === 'lunas' && transaction.customer_bundle_id) {
      await activateCustomerBundleOnPaid(connection, transaction.customer_bundle_id);
    }
    await syncTransactionStatusFromAssignments(connection, transactionId);

    return { paymentId, ...summary };
  } catch (error) {
    // Saldo sudah terpotong di database lain: kembalikan bila pencatatan di Cleanox gagal.
    if (memberDebit) await refundMemberBalance(memberDebit);
    throw error;
  }
}

/**
 * Batalkan satu pembayaran (tidak dihapus agar jejak kas tetap ada).
 * Harus dipanggil di dalam transaksi database; melempar PosPaymentError bila melanggar aturan.
 */
export async function voidPosPayment(connection, { transactionId, paymentId, reason, actorId = null }) {
  const voidReason = String(reason ?? '').trim();
  assertRule(voidReason, 'Alasan pembatalan wajib diisi');
  assertRule(
    voidReason.length <= VOID_REASON_MAX_LENGTH,
    `Alasan pembatalan maksimal ${VOID_REASON_MAX_LENGTH} karakter`
  );

  const transaction = await lockTransaction(connection, transactionId);
  const [[payment]] = await connection.query(
    `SELECT p.id, p.voided_at, p.amount, p.mywaschen_customer_id, p.mywaschen_debit_id,
            pm.\`group\` AS method_group
     FROM tr_transaction_payments p
     INNER JOIN mst_payment_method pm ON pm.id = p.payment_method_id
     WHERE p.id = ? AND p.transaction_id = ?
     FOR UPDATE`,
    [paymentId, transactionId]
  );
  assertRule(payment, 'Pembayaran tidak ditemukan', 404);
  assertRule(!payment.voided_at, 'Pembayaran sudah dibatalkan', 409);

  const isBundlePurchase = String(transaction.entry_kind || '') === 'bundle_purchase';
  if (isBundlePurchase && transaction.customer_bundle_id) {
    const [[usage]] = await connection.query(
      `SELECT SUM(CASE WHEN remaining_amount < initial_amount THEN 1 ELSE 0 END) AS used_rows
       FROM tr_customer_bundle_balances
       WHERE customer_bundle_id = ?`,
      [transaction.customer_bundle_id]
    );
    assertRule(
      Number(usage?.used_rows || 0) === 0,
      'Pembayaran paket yang sudah dipakai tidak dapat dibatalkan',
      409
    );
  }

  await connection.query(
    `UPDATE tr_transaction_payments
     SET voided_at = NOW(), voided_by = ?, void_reason = ?
     WHERE id = ?`,
    [actorId, voidReason, paymentId]
  );

  const remainingPayments = await loadActivePayments(connection, transactionId);
  if (remainingPayments.length === 0) {
    await connection.query(`UPDATE tr_transactions SET payment_method_id = NULL WHERE id = ?`, [
      transactionId,
    ]);
  }
  const wasCompensation = isCompensationMethod(payment);
  if (wasCompensation) {
    await connection.query(
      `UPDATE tr_transactions
       SET compensation_reason = NULL, compensation_chronology = NULL,
           compensation_complaint_id = NULL, compensation_complaint_nota = NULL,
           compensation_complaint_name = NULL, compensation_complaint_outlet = NULL
       WHERE id = ?`,
      [transactionId]
    );
  }

  let summary = await syncPosPaymentSummary(connection, transactionId);
  // Compensation dan Collaboration mengubah total: hitung ulang agar harga (dan promo) kembali.
  if (wasCompensation || isCollaborationMethod(payment)) {
    await recalcPosTransactionMoney(connection, transactionId, { actorId });
    summary = await syncPosPaymentSummary(connection, transactionId);
  }

  if (isBundlePurchase && transaction.customer_bundle_id && summary.paymentStatus !== 'lunas') {
    await connection.query(
      `UPDATE tr_customer_bundles
       SET status = 'pending_payment', activated_at = NULL, expires_at = NULL, updated_at = NOW()
       WHERE id = ? AND status IN ('active', 'pending_payment')`,
      [transaction.customer_bundle_id]
    );
  }
  await syncTransactionStatusFromAssignments(connection, transactionId);

  // Paling akhir, setelah semua perubahan Cleanox berhasil. Gagal mengembalikan saldo
  // menggagalkan pembatalan (pemanggil me-rollback).
  if (payment.mywaschen_debit_id) {
    await refundMemberBalance({
      customerId: Number(payment.mywaschen_customer_id),
      amount: Number(payment.amount),
      debitId: Number(payment.mywaschen_debit_id),
      transactionNo: transaction.transaction_no,
    });
  }

  return summary;
}
