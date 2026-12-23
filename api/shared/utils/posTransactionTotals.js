import { buildCustomerOrderMessage } from './posCustomerOrderMessage.js';
import { buildGroupOrderMessage } from './posGroupOrderMessage.js';
import { appendTrackingLine } from './customerTracking.js';
import { isGeneralCleaningCategory } from './posGeneralCleaningBilling.js';
import {
  isMeterPricedService,
  isMeterPricingPending,
  resolveMeterValue,
} from './posMeterServices.js';
import { computeTransactionPromoDiscount } from './posTransactionPromo.js';
import {
  COMPENSATION_RATE,
  isCollaborationMethod,
  isCompensationMethod,
} from './posCollaborationPayment.js';
import { syncPosPaymentSummary } from './posPaymentSummary.js';

function toMoney(value) {
  return Number(Number(value || 0).toFixed(2));
}

/**
 * Item tanpa promo (harga bruto). Dipakai saat metode Compensation aktif: promo tidak berlaku,
 * tetapi datanya tetap utuh di database agar kembali berlaku saat metode diganti.
 * line_total sudah berupa harga setelah promo, jadi menambah promo_discount_amount mengembalikan harga bruto.
 */
export function stripItemPromo(item) {
  return {
    ...item,
    promo_name_snapshot: null,
    promo_type_snapshot: null,
    promo_value_snapshot: null,
    promo_discount_amount: 0,
    final_price_snapshot: item.base_price_snapshot,
    line_total: toMoney(Number(item.line_total || 0) + Number(item.promo_discount_amount || 0)),
  };
}

export async function isCompensationPaymentMethodId(connection, methodId) {
  if (!methodId) return false;
  const [[methodRow]] = await connection.query(
    `SELECT \`group\` AS method_group FROM mst_payment_method WHERE id = ? LIMIT 1`,
    [methodId]
  );
  return isCompensationMethod(methodRow);
}

/**
 * Recalc subtotal / discount / final + regenerate order messages.
 * Must run inside an open DB transaction.
 */
export async function recalcPosTransactionMoney(
  connection,
  transactionId,
  { actorId = null, syncPayments = true } = {}
) {
  const [[transaction]] = await connection.query(
    `SELECT * FROM tr_transactions WHERE id = ? LIMIT 1`,
    [transactionId]
  );
  if (!transaction) {
    throw new Error('Transaksi POS tidak ditemukan');
  }

  const [items] = await connection.query(
    `SELECT
      i.*,
      s.name AS service_name,
      s.satuan_name,
      c.name AS category_name
     FROM tr_transaction_items i
     INNER JOIN mst_services s ON s.id = i.service_id
     LEFT JOIN mst_category c ON c.id = s.category_id
     WHERE i.transaction_id = ?
     ORDER BY i.id ASC`,
    [transactionId]
  );

  const hasHeaderPromo = Boolean(transaction.promo_type_snapshot);
  const pricingFinalizedAt = transaction.pricing_finalized_at;

  let subtotal = 0;
  let promoPart = 0;
  let hasMeterPending = false;

  for (const row of items) {
    // Bundle lines are prepaid quota — exclude from billable subtotal / promo / diskon.
    if (String(row.item_source || 'regular') === 'bundle') continue;

    const isGc = isGeneralCleaningCategory(row.category_name);
    if (isGc && !pricingFinalizedAt) continue;
    if (
      isMeterPricingPending({
        satuanName: row.satuan_name,
        unitLabel: row.unit_label,
        meter: row.meter,
      })
    ) {
      hasMeterPending = true;
      continue;
    }

    const rowQty = Math.max(1, Number(row.qty || 1));
    const rowMeter = resolveMeterValue({
      satuanName: row.satuan_name,
      unitLabel: row.unit_label,
      meter: row.meter,
    });
    const rowBillable = isMeterPricedService({
      satuanName: row.satuan_name,
      unitLabel: row.unit_label,
    })
      ? rowQty * Number(rowMeter || 0)
      : rowQty;

    subtotal += Number(row.base_price_snapshot || 0) * rowBillable;
    if (!hasHeaderPromo) {
      promoPart += Number(row.promo_discount_amount || 0);
    }
  }

  if (hasHeaderPromo) {
    promoPart = computeTransactionPromoDiscount({
      subtotal,
      promoType: transaction.promo_type_snapshot,
      promoValue: transaction.promo_value_snapshot,
    }).discountAmount;
  }

  const diskonPart = computeTransactionPromoDiscount({
    subtotal,
    promoType: transaction.discount_type_snapshot,
    promoValue: transaction.discount_value_snapshot,
  }).discountAmount;

  let isCollaboration = false;
  let isCompensation = false;
  if (transaction.payment_method_id) {
    const [[methodRow]] = await connection.query(
      `SELECT \`group\` AS method_group
       FROM mst_payment_method
       WHERE id = ?
       LIMIT 1`,
      [transaction.payment_method_id]
    );
    isCollaboration = isCollaborationMethod(methodRow);
    isCompensation = isCompensationMethod(methodRow);
  }

  // Compensation: promo/diskon tidak berlaku; harga layanan (subtotal) dipotong 50%, transport tetap penuh.
  const discount = isCompensation
    ? 0
    : toMoney(Math.min(subtotal, Math.max(0, promoPart) + Math.max(0, diskonPart)));
  const compensationAmount = isCompensation ? toMoney(subtotal * COMPENSATION_RATE) : 0;
  const isHomeService = String(transaction.service_mode || '') === 'home_service';
  const transportFee = toMoney(isHomeService ? Number(transaction.transport_fee || 0) : 0);
  let finalAmount = toMoney(subtotal - discount - compensationAmount + transportFee);

  if (isCollaboration) {
    finalAmount = 0;
  }

  const hasGcPending =
    !pricingFinalizedAt &&
    items.some(
      (row) =>
        isGeneralCleaningCategory(row.category_name) &&
        String(row.item_source || 'regular') !== 'bundle'
    );

  const [workerRows] = await connection.query(
    `SELECT employee_id, employee_name
     FROM tr_worker_assignments
     WHERE transaction_id = ?
       AND assignment_status NOT IN ('Cancelled', 'Rejected', 'Replaced')
     ORDER BY id ASC`,
    [transactionId]
  );

  const messageItems = (isCompensation ? items.map(stripItemPromo) : items).map((row) => ({
    service_name: row.service_name,
    qty: row.qty,
    meter: row.meter,
    satuan_name: row.satuan_name || null,
    unit_label: row.unit_label || null,
    base_price: row.base_price_snapshot,
    original_price: row.original_price_snapshot,
    final_price_per_unit: row.final_price_snapshot,
    line_total: row.line_total,
    promo_type: hasHeaderPromo ? null : row.promo_type_snapshot,
    promo_value: hasHeaderPromo ? null : row.promo_value_snapshot,
    category_name: row.category_name || null,
  }));

  const groupMessageTemplate = buildGroupOrderMessage({
    customerName: transaction.customer_name,
    customerPhone: transaction.customer_phone,
    customerAddress: transaction.customer_address,
    serviceDate: transaction.service_date,
    items: messageItems,
    totalPeople: transaction.total_people,
    notes: transaction.notes,
    finalAmount,
    pricingFinalized: !hasGcPending,
    workers: workerRows.map((row) => ({
      full_name: row.employee_name,
      phone_number: null,
    })),
  });

  const customerMessageTemplate = appendTrackingLine(
    buildCustomerOrderMessage({
      customerName: transaction.customer_name,
      customerPhone: transaction.customer_phone,
      customerAddress: transaction.customer_address,
      serviceDate: transaction.service_date,
      items: messageItems,
      totalPeople: transaction.total_people,
      finalAmount,
      pricingFinalized: !hasGcPending,
    }),
    transaction.transaction_no
  );

  await connection.query(
    `UPDATE tr_transactions
     SET subtotal_amount = ?,
         discount_amount = ?,
         compensation_amount = ?,
         transport_fee = ?,
         final_amount = ?,
         group_message_template = ?,
         customer_message_template = ?,
         updated_by = ?,
         updated_at = NOW()
     WHERE id = ?`,
    [
      toMoney(subtotal),
      toMoney(discount),
      compensationAmount,
      transportFee,
      toMoney(finalAmount),
      groupMessageTemplate,
      customerMessageTemplate,
      actorId,
      transactionId,
    ]
  );

  // Total berubah, jadi status DP/lunas bisa berubah: sinkronkan ringkasan pembayaran.
  if (syncPayments) {
    await syncPosPaymentSummary(connection, transactionId);
  }

  return {
    subtotal: toMoney(subtotal),
    discount: toMoney(discount),
    compensationAmount,
    transportFee,
    finalAmount: toMoney(finalAmount),
    pricingPending: hasGcPending || hasMeterPending,
    items,
    transaction,
  };
}
