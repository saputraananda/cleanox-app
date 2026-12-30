// Hitungan dashboard beranda Cleanox, tanpa akses database. Semua tanggal berbentuk 'YYYY-MM-DD'.

const DAY_MS = 24 * 60 * 60 * 1000;
const TEST_CUSTOMER_NAME_PARTS = ['dumm', 'tes', 'haiyun', 'kiyalalala', 'puspaaa', 'haji'];
export const CLEANOX_ONLY_OUTLET = 'Cleanox';

const daysInclusive = (start, end) => Math.round((Date.parse(end) - Date.parse(start)) / DAY_MS) + 1;
const round2 = (value) => Math.round(value * 100) / 100;

function sumByOutlet(rows) {
  const totals = new Map();
  rows.forEach((row) => totals.set(row.outlet, (totals.get(row.outlet) || 0) + Number(row.amount || 0)));
  return totals;
}

function countSegments(orders, dateStart) {
  const counts = new Map();
  orders
    .filter((order) => !TEST_CUSTOMER_NAME_PARTS.some((part) => String(order.customer_name || '').toLowerCase().includes(part)))
    .forEach((order) => {
      const count = counts.get(order.outlet) || { loyal_count: 0, regular_count: 0, one_time_count: 0, new_customer_count: 0 };
      const days = Number(order.order_days);
      count[days >= 4 ? 'loyal_count' : days >= 2 ? 'regular_count' : 'one_time_count'] += 1;
      if (order.first_order >= dateStart) count.new_customer_count += 1;
      counts.set(order.outlet, count);
    });
  return counts;
}

// Saldo sudah dihitung cabang saat topup, jadi pemakaiannya tidak dihitung lagi sebagai penjualan cabang.
const isBranchSale = (row) => !Number(row.is_balance);

/** Performa per cabang yang punya target. */
export function buildOutletPerformance({ payments, topups, targets, orders, period }) {
  const { date_start: dateStart, date_end: dateEnd, as_of_date: asOfDate } = period;
  const sales = [...payments.filter(isBranchSale), ...topups].filter((row) => row.tanggal <= asOfDate);
  const actual = sumByOutlet(sales);
  const actualAsOfDate = sumByOutlet(sales.filter((row) => row.tanggal === asOfDate));
  const cleanoxSales = sumByOutlet(payments.filter((row) => row.is_cleanox && row.tanggal <= asOfDate));
  const segments = countSegments(orders, dateStart);
  const dateCount = daysInclusive(dateStart, asOfDate);
  const totalDay = daysInclusive(dateStart, dateEnd);
  const elapsed = dateCount / totalDay;

  return targets.map(({ outlet, nominal }) => {
    const target = Number(nominal);
    const actualSales = actual.get(outlet) || 0;
    return {
      outlet,
      date_count: dateCount,
      total_day: totalDay,
      persen_target_kumulatif: round2(elapsed * 100),
      target_kumulatif_sales: elapsed * target,
      target_bulanan: target,
      actual_sales: actualSales,
      actual_hari_ini: actualAsOfDate.get(outlet) || 0,
      gap_nominal: actualSales - elapsed * target,
      persen_actual: target ? round2((actualSales / target) * 100) : null,
      persen_gap: target ? round2((actualSales / target - elapsed) * 100) : null,
      cleanox_sales: cleanoxSales.get(outlet) || 0,
      ...(segments.get(outlet) || { loyal_count: 0, regular_count: 0, one_time_count: 0, new_customer_count: 0 }),
    };
  });
}

/** Satu baris per nota Cleanox; pembayaran dalam periode dijumlahkan. */
export function buildCleanoxNotaDetails(payments) {
  const notas = new Map();
  payments.filter((row) => row.is_cleanox).forEach((row) => {
    const nota = notas.get(row.no_nota);
    if (!nota) {
      notas.set(row.no_nota, {
        outlet: row.outlet,
        no_nota: row.no_nota,
        customer_nama: row.customer_nama,
        pembuat_nota: row.pembuat_nota,
        tgl_terima: row.tgl_terima,
        tgl_selesai: row.tgl_selesai,
        waktu_pembayaran: row.waktu_pembayaran,
        nominal_bayar: Number(row.amount || 0),
        daftar_item: row.daftar_item,
      });
      return;
    }
    nota.nominal_bayar += Number(row.amount || 0);
    if (row.waktu_pembayaran < nota.waktu_pembayaran) nota.waktu_pembayaran = row.waktu_pembayaran;
  });
  return [...notas.values()].sort((a, b) =>
    a.outlet.localeCompare(b.outlet) || a.waktu_pembayaran - b.waktu_pembayaran || a.no_nota.localeCompare(b.no_nota));
}

export function buildDailyTrends(payments, topups, asOfDate) {
  const toTrendRows = (rows) => rows
    .filter((row) => row.tanggal <= asOfDate)
    .map((row) => ({ tanggal: row.tanggal, outlet: row.outlet, sales: Number(row.amount || 0) }));
  return {
    // Saldo yang dipakai untuk nota Cleanox tetap masuk total, karena porsi Cleanox = total - waschenOnly.
    total: toTrendRows([...payments.filter((row) => row.is_cleanox || isBranchSale(row)), ...topups]),
    waschenOnly: toTrendRows([...payments.filter((row) => !row.is_cleanox && isBranchSale(row)), ...topups]),
  };
}

export function buildCleanoxOnly(posPayments) {
  const tunai = posPayments.filter((row) => row.method_group === 'Tunai').reduce((sum, row) => sum + Number(row.amount), 0);
  const total = posPayments.reduce((sum, row) => sum + Number(row.amount), 0);
  return {
    rows: posPayments.length ? [{ outlet: CLEANOX_ONLY_OUTLET, tunai, non_tunai: total - tunai, total }] : [],
    details: posPayments.map((row) => ({
      no_nota: row.no_nota,
      customer_nama: row.customer_nama,
      outlet: CLEANOX_ONLY_OUTLET,
      waktu_pembayaran: row.waktu_pembayaran,
      jenis_bayar: row.method_name,
      nominal_bayar: Number(row.amount),
      daftar_item: row.daftar_item,
    })),
  };
}
