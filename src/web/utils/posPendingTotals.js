export const TEMP_TOTAL_LABEL = 'Total Sementara';
export const PENDING_GC_NOTE = '+ GC Menyesuaikan total jam pengerjaan';
export const PENDING_METER_NOTE = '+ Menyesuaikan total ukuran meter';
export const PENDING_GC_METER_NOTE = '+ GC menyesuaikan jam & ukuran meter';

/** @returns {string|null} */
export function getPendingTotalNote({ gcPending = false, meterPending = false } = {}) {
  if (gcPending && meterPending) return PENDING_GC_METER_NOTE;
  if (gcPending) return PENDING_GC_NOTE;
  if (meterPending) return PENDING_METER_NOTE;
  return null;
}

export const COMPENSATION_ROW_LABEL = 'Potongan Compensation (50%)';

/** Nota DP: baris "Terbayar (DP)" dan "Sisa tagihan" yang ditampilkan di bawah baris TOTAL. */
export function buildPartialPaymentRows(transaction) {
  const paidAmount = Number(transaction?.paid_amount || 0);
  if (String(transaction?.payment_status || '').toLowerCase() !== 'dp' || paidAmount <= 0) return [];
  const finalAmount = Number(transaction?.final_amount ?? transaction?.total_amount ?? 0);
  return [
    { label: 'Terbayar (DP)', amount: paidAmount },
    { label: 'Sisa tagihan', amount: Math.max(0, finalAmount - paidAmount) },
  ];
}

export function buildTotalsSummary({ transaction, gcPending = false, meterPending = false }) {
  const pending = Boolean(gcPending || meterPending);
  const compensationAmount = Number(transaction?.compensation_amount || 0);
  return {
    pending,
    rows: [
      { label: 'Subtotal', amount: Number(transaction?.subtotal_amount || 0) },
      { label: 'Diskon', amount: Number(transaction?.discount_amount || 0) },
      ...(compensationAmount > 0
        ? [{ label: COMPENSATION_ROW_LABEL, amount: compensationAmount }]
        : []),
      { label: 'Biaya Transport', amount: Number(transaction?.transport_fee || 0) },
    ],
    afterTotalRows: buildPartialPaymentRows(transaction),
    totalLabel: pending ? TEMP_TOTAL_LABEL : 'TOTAL',
    totalAmount: Number(transaction?.final_amount || 0),
    note: getPendingTotalNote({ gcPending, meterPending }),
  };
}
