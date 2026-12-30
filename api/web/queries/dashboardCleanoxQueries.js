// Query baca dashboard beranda Cleanox: By Waschen dari MyWaschen, Cleanox Only dari POS Cleanox.
import cleanoxPool, { aloraPool, myWaschenPool } from '../../shared/db/cleanox.js';

// koreksi lama yang ditetapkan manual
const EXCLUDED_ORDER_NOS = [
  'JDS250308134809893', 'JRC250412083723856', 'LKZ250422142258203', 'QSE250429084550314', 'POS250430090223407',
  'MDR250430160351857', 'TSI250501092607556', 'YOX250501094449877', 'PWX250501094618850', 'CAY250501162309243',
  'AIR250502165019925', 'VYO250504101231388', 'BPZ250505153114890', 'YNZ250506084550029', 'LPA250509104354921',
  'JKM250509133602454', 'ATR250509155731919', 'UVN250509155937609', 'COZ250510085855458', 'KCE250510092127311',
  'PPR250511104248281', 'ULX250511141125683', 'CPD250511150921365', 'MSB250512102328567', 'YSS250512142214977',
  'ESY250514094634398', 'VOE250514104206010', 'NPA250514134849617', 'KIZ250514150134296', 'RJR250514150240950',
  'VBJ250521105035645', 'WSL250612090231990', 'XND250612090410209', 'ESZ250622092835859', 'VRB250705145607387',
  'WNP250707092257535', 'ZQN250707095003871', 'ZQG250723150341368', 'SNR250726152557061', 'ZTZ250819164141353',
  'MLL250911095440273', 'OXI250916160645735', 'TYO250919133458354', 'OSD250919135615402', 'QGC250927143951995',
  'FGH251010145932475', 'EYF251013085108373', 'VPA251015090406450', 'LIZ251019134650581', 'DOT251027093136503',
  'ORC251027100046038', 'KZZ251119154110977',
];

// nota yang penghapusannya sudah disetujui tidak dihitung
const NOT_DELETED_SQL = 'NOT (t.is_delete_requested = 1 AND COALESCE(t.delete_approval_status, 0) = 1)';
const HAS_CLEANOX_SQL = 'EXISTS (SELECT 1 FROM tr_transaction_detail d WHERE d.transaction_id = t.id AND d.is_cleanox = 1)';

async function loadEmployeeNames(employeeIds) {
  if (!employeeIds.length) return new Map();
  const [rows] = await aloraPool.query('SELECT employee_id, full_name FROM mst_employee WHERE employee_id IN (?)', [employeeIds]);
  return new Map(rows.map((row) => [row.employee_id, row.full_name]));
}

/** Pembayaran nota Waschen dalam rentang. Saldo gratis bukan pendapatan; `is_balance` menandai potong saldo. */
export async function loadWaschenPayments(dateStart, dateEnd) {
  const [rows] = await myWaschenPool.query(
    `SELECT t.id AS transaction_id, t.order_no AS no_nota, o.full_name AS outlet, l.amount,
            DATE_FORMAT(l.created_at, '%Y-%m-%d') AS tanggal, l.created_at AS waktu_pembayaran,
            c.name AS customer_nama, t.order_date AS tgl_terima, t.estimated_finished_at AS tgl_selesai,
            t.cashier_employee_id, t.legacy_cashier_name, ${HAS_CLEANOX_SQL} AS is_cleanox,
            (LOWER(COALESCE(l.payment_method, '')) LIKE 'potong saldo%') AS is_balance
       FROM tr_payment_log l
       JOIN tr_transaction t ON t.id = l.transaction_id
       JOIN mst_outlet o ON o.id = t.outlet_id
       LEFT JOIN mst_customer c ON c.id = t.customer_id
      WHERE l.created_at >= ? AND l.created_at < DATE_ADD(?, INTERVAL 1 DAY)
        AND l.log_type IN ('DP', 'Lunas', 'Pelunasan')
        AND LOWER(COALESCE(l.payment_method, '')) NOT REGEXP 'potong saldo (kompensasi|partnership|kol)'
        AND ${NOT_DELETED_SQL}
        AND t.order_no NOT IN (?)
        AND NOT (o.full_name LIKE '%legenda%' AND (COALESCE(c.name, '') LIKE '%haji%'
             OR EXISTS (SELECT 1 FROM tr_transaction_detail h WHERE h.transaction_id = t.id AND h.service_name LIKE '%haji%')))`,
    [dateStart, dateEnd, EXCLUDED_ORDER_NOS]
  );

  const cleanoxIds = [...new Set(rows.filter((row) => row.is_cleanox).map((row) => row.transaction_id))];
  const [items] = cleanoxIds.length
    ? await myWaschenPool.query(
        `SELECT transaction_id, GROUP_CONCAT(DISTINCT service_name ORDER BY service_name SEPARATOR ', ') AS daftar_item
           FROM tr_transaction_detail WHERE transaction_id IN (?) GROUP BY transaction_id`,
        [cleanoxIds]
      )
    : [[]];
  const itemsById = new Map(items.map((row) => [row.transaction_id, row.daftar_item]));
  const names = await loadEmployeeNames([...new Set(rows.map((row) => row.cashier_employee_id).filter(Boolean))]);

  return rows.map((row) => ({
    ...row,
    daftar_item: itemsById.get(row.transaction_id) || null,
    pembuat_nota: names.get(row.cashier_employee_id) || row.legacy_cashier_name,
  }));
}

export async function loadWaschenTopups(dateStart, dateEnd) {
  const [rows] = await myWaschenPool.query(
    `SELECT o.full_name AS outlet, d.amount, DATE_FORMAT(d.created_at, '%Y-%m-%d') AS tanggal
       FROM tr_customer_deposit d
       JOIN mst_outlet o ON o.id = d.outlet_id
      WHERE d.type = 'Topup' AND d.created_at >= ? AND d.created_at < DATE_ADD(?, INTERVAL 1 DAY)`,
    [dateStart, dateEnd]
  );
  return rows;
}

export async function loadWaschenTargets(startYearMonth, endYearMonth) {
  const [rows] = await myWaschenPool.query(
    `SELECT o.full_name AS outlet, SUM(m.nominal) AS nominal
       FROM mst_target_waschen m
       JOIN mst_outlet o ON o.id = m.outlet_id AND o.is_event = 0
      WHERE (m.tahun * 100 + m.bulan) BETWEEN ? AND ?
      GROUP BY o.id, o.full_name
      ORDER BY o.full_name`,
    [startYearMonth, endYearMonth]
  );
  return rows;
}

/** Jumlah hari transaksi tiap pelanggan dalam rentang, dikelompokkan ke cabang pilihannya. */
export async function loadWaschenCustomerOrders(dateStart, asOfDate) {
  const [rows] = await myWaschenPool.query(
    `SELECT o.full_name AS outlet, c.name AS customer_name, COUNT(DISTINCT DATE(t.order_date)) AS order_days,
            (SELECT DATE_FORMAT(MIN(f.order_date), '%Y-%m-%d') FROM tr_transaction f WHERE f.customer_id = c.id) AS first_order
       FROM tr_transaction t
       JOIN mst_customer c ON c.id = t.customer_id
       JOIN mst_outlet o ON o.id = COALESCE(c.preferred_outlet_id, t.outlet_id)
      WHERE t.order_date >= ? AND t.order_date < DATE_ADD(?, INTERVAL 1 DAY)
        AND ${NOT_DELETED_SQL}
        AND NOT EXISTS (SELECT 1 FROM tr_transaction_detail h WHERE h.transaction_id = t.id AND h.service_name LIKE '%haji%')
      GROUP BY c.id, c.name, o.full_name`,
    [dateStart, asOfDate]
  );
  return rows;
}

export async function loadPosPayments(dateStart, dateEnd) {
  const [rows] = await cleanoxPool.query(
    `SELECT t.transaction_no AS no_nota, t.customer_name AS customer_nama, p.amount,
            p.paid_date AS waktu_pembayaran, pm.\`group\` AS method_group, pm.name AS method_name,
            (SELECT GROUP_CONCAT(DISTINCT s.name ORDER BY s.name SEPARATOR ', ')
               FROM tr_transaction_items i JOIN mst_services s ON s.id = i.service_id
              WHERE i.transaction_id = t.id) AS daftar_item
       FROM tr_transaction_payments p
       JOIN tr_transactions t ON t.id = p.transaction_id
       LEFT JOIN mst_payment_method pm ON pm.id = p.payment_method_id
      WHERE p.voided_at IS NULL AND t.status <> 'Cancelled'
        AND DATE(p.paid_date) BETWEEN ? AND ?
      ORDER BY p.paid_date, p.id`,
    [dateStart, dateEnd]
  );
  return rows;
}

export async function loadPeriodsAndOutlets() {
  const [periods] = await myWaschenPool.query(
    `SELECT DISTINCT
            CASE WHEN DAY(t.order_date) >= 26 AND MONTH(t.order_date) = 12 THEN YEAR(t.order_date) + 1 ELSE YEAR(t.order_date) END AS yr,
            CASE WHEN DAY(t.order_date) >= 26 THEN MONTH(t.order_date) % 12 + 1 ELSE MONTH(t.order_date) END AS mo
       FROM tr_transaction t
      WHERE t.order_date IS NOT NULL AND ${HAS_CLEANOX_SQL}
      ORDER BY yr DESC, mo DESC`
  );
  const [outlets] = await myWaschenPool.query('SELECT full_name FROM mst_outlet WHERE is_active = 1 AND is_event = 0 ORDER BY full_name');
  return { periods, outlets: outlets.map((row) => row.full_name) };
}
