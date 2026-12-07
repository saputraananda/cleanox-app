// Aturan limit kasbon/pinjaman Cleanox. Harus sama dengan
// backend-superapp/controllers/Cleanox/utils/kasbonLimitCleanox.js.
import { cleanoxPool, aloraPool } from '../db/cleanox.js';

const CLEANOX_COMPANY_ID = 3;
const MAX_TENOR = 36;

const pad = (value) => String(value).padStart(2, '0');
const formatRupiah = (value) => `Rp ${value.toLocaleString('id-ID')}`;

function shiftMonth(year, month, delta) {
  const date = new Date(Date.UTC(year, month - 1 + delta, 1));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 };
}

// Cutoff bulan X = tanggal 26 bulan sebelumnya s/d tanggal 25 bulan X (waktu Jakarta).
export function currentCutoff(date = new Date()) {
  const [year, month, day] = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date).split('-').map(Number);
  const end = day >= 26 ? shiftMonth(year, month, 1) : { year, month };
  const start = shiftMonth(end.year, end.month, -1);
  return {
    start: `${start.year}-${pad(start.month)}-26`,
    end: `${end.year}-${pad(end.month)}-25`,
  };
}

export function splitInstallments(total, tenor) {
  const count = Math.max(1, Math.floor(Number(tenor) || 1));
  const whole = Math.round(Number(total) || 0);
  const each = Math.floor(whole / count);
  const amounts = Array.from({ length: count }, () => each);
  amounts[count - 1] = whole - each * (count - 1);
  return amounts;
}

// Kasbon selalu satu termin; pinjaman 1–36. Mengembalikan null bila tidak valid.
export function resolveTenor(type, value) {
  if (type !== 'pinjaman') return 1;
  const tenor = Number(value);
  return Number.isInteger(tenor) && tenor >= 1 && tenor <= MAX_TENOR ? tenor : null;
}

// Beban cutoff berjalan: pengajuan yang menunggu + cicilan terjadwal + pengajuan lama tanpa jadwal.
async function getReservedAmount(employeeId, excludeId) {
  const cutoff = currentCutoff();
  const excluded = excludeId || 0;
  const [[row]] = await cleanoxPool.query(
    `SELECT COALESCE(SUM(hold), 0) AS total FROM (
       SELECT CASE WHEN k.type = 'pinjaman'
                THEN FLOOR(k.amount_requested / GREATEST(k.tenor_count, 1))
                ELSE k.amount_requested END AS hold
       FROM tr_worker_kasbon k
       WHERE k.worker_id = ? AND k.id <> ? AND k.status IN ('pengajuan', 'proses')

       UNION ALL

       SELECT p.amount
       FROM tr_worker_kasbon_payment p
       JOIN tr_worker_kasbon k ON k.id = p.kasbon_id
       WHERE k.worker_id = ? AND k.id <> ? AND k.status = 'disetujui' AND p.status = 'belum'
         AND p.due_date >= ? AND (k.type <> 'pinjaman' OR p.due_date <= ?)

       UNION ALL

       -- Pinjaman lama: sisa pokok. Kasbon lama: hanya bila disetujui di cutoff berjalan.
       SELECT CASE
                WHEN k.type = 'pinjaman' THEN GREATEST(
                  COALESCE(k.amount_approved, k.amount_requested)
                  - COALESCE((SELECT SUM(m.amount) FROM tr_worker_kasbon_payment m
                              WHERE m.kasbon_id = k.id AND m.status = 'terbayar'), 0), 0)
                WHEN COALESCE(DATE(k.approved_at), k.submission_date) >= ?
                  THEN COALESCE(k.amount_approved, k.amount_requested)
                ELSE 0 END
       FROM tr_worker_kasbon k
       WHERE k.worker_id = ? AND k.id <> ? AND k.status = 'disetujui'
         AND NOT EXISTS (SELECT 1 FROM tr_worker_kasbon_payment s
                         WHERE s.kasbon_id = k.id AND s.installment_no IS NOT NULL)
     ) AS holds`,
    [
      employeeId, excluded,
      employeeId, excluded, cutoff.start, cutoff.end,
      cutoff.start, employeeId, excluded,
    ]
  );
  return Number(row.total) || 0;
}

export async function buildKasbonSummary(employeeId, excludeId = null) {
  const [[employee]] = await aloraPool.query(
    `SELECT take_home_pay FROM mst_employee
     WHERE employee_id = ? AND company_id = ? AND is_deleted = 0 AND exit_date IS NULL
     LIMIT 1`,
    [employeeId, CLEANOX_COMPANY_ID]
  );
  const salary = Number(employee?.take_home_pay) || 0;
  const limit = Math.floor(salary / 2);
  const reserved = await getReservedAmount(employeeId, excludeId);
  const cutoff = currentCutoff();
  return {
    limit,
    sekarang: reserved,
    sisa: Math.max(0, limit - reserved),
    hasSalary: salary > 0,
    cutoffStart: cutoff.start,
    cutoffEnd: cutoff.end,
  };
}

// Mengembalikan pesan penolakan, atau null bila pengajuan masih dalam limit.
export async function checkKasbonLimit({ employeeId, type, amount, tenor, excludeId = null }) {
  const summary = await buildKasbonSummary(employeeId, excludeId);
  if (!summary.hasSalary) return 'Take Home Pay belum diisi HRD. Pengajuan belum bisa dikirim.';

  const charge = type === 'pinjaman' ? splitInstallments(amount, tenor)[0] : amount;
  if (charge <= summary.sisa) return null;

  return type === 'pinjaman'
    ? `Cicilan bulan ini (${formatRupiah(charge)}) melebihi sisa limit (${formatRupiah(summary.sisa)}).`
    : `Jumlah melebihi sisa limit (${formatRupiah(summary.sisa)}).`;
}
