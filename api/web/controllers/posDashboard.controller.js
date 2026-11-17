import cleanoxPool from '../../shared/db/cleanox.js';

/** Jakarta (UTC+7) — mirror DashboardCleanox.controller.js */
function getJakartaDate() {
  const now = new Date();
  const jktOffset = 7 * 60;
  return new Date(now.getTime() + (jktOffset + now.getTimezoneOffset()) * 60 * 1000);
}

function formatDate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Periode bulan X = 26 (X-1) s/d 25 X (sama SuperApp) */
function cutoffStart(year, month) {
  const y = Number(year);
  const m = Number(month);
  const prevMonth = m === 1 ? 12 : m - 1;
  const prevYear = m === 1 ? y - 1 : y;
  return `${prevYear}-${String(prevMonth).padStart(2, '0')}-26`;
}

function cutoffEnd(year, month) {
  const y = Number(year);
  const m = Number(month);
  return `${y}-${String(m).padStart(2, '0')}-25`;
}

function getActiveCutoffPeriod(jkt = getJakartaDate()) {
  const day = jkt.getDate();
  const month = jkt.getMonth() + 1;
  const year = jkt.getFullYear();
  if (day >= 26) {
    if (month === 12) return { yr: year + 1, mo: 1 };
    return { yr: year, mo: month + 1 };
  }
  return { yr: year, mo: month };
}

function resolvePeriod(filterType, { year, month, startDate, endDate }) {
  if (filterType === 'rentang' && startDate && endDate) {
    return {
      date_start: startDate,
      date_end: endDate,
      year: null,
      month: null,
    };
  }

  if (filterType === 'tahun' && year) {
    const y = Number(year);
    if (!y) {
      throw new Error('Periode tahun tidak valid');
    }
    const todayJkt = formatDate(getJakartaDate());
    const yearEnd = `${y}-12-25`;
    return {
      date_start: `${y - 1}-12-26`,
      date_end: todayJkt < yearEnd ? todayJkt : yearEnd,
      year: y,
      month: null,
    };
  }

  const y = Number(year);
  const m = Number(month);
  if (!y || !m || m < 1 || m > 12) {
    throw new Error('Periode bulan tidak valid');
  }
  return {
    date_start: cutoffStart(y, m),
    date_end: cutoffEnd(y, m),
    year: y,
    month: m,
  };
}

export const getAvailablePeriods = async (_req, res) => {
  try {
    const [rows] = await cleanoxPool.query(
      `SELECT DISTINCT
         CASE
           WHEN DAY(DATE(COALESCE(payment_settled_date, service_date))) >= 26 THEN
             CASE WHEN MONTH(DATE(COALESCE(payment_settled_date, service_date))) = 12 THEN YEAR(DATE(COALESCE(payment_settled_date, service_date))) + 1 ELSE YEAR(DATE(COALESCE(payment_settled_date, service_date))) END
           ELSE YEAR(DATE(COALESCE(payment_settled_date, service_date)))
         END AS yr,
         CASE
           WHEN DAY(DATE(COALESCE(payment_settled_date, service_date))) >= 26 THEN
             CASE WHEN MONTH(DATE(COALESCE(payment_settled_date, service_date))) = 12 THEN 1 ELSE MONTH(DATE(COALESCE(payment_settled_date, service_date))) + 1 END
           ELSE MONTH(DATE(COALESCE(payment_settled_date, service_date)))
         END AS mo
       FROM tr_transactions
       WHERE (payment_settled_date IS NOT NULL OR service_date IS NOT NULL)
         AND status <> 'Cancelled'
       ORDER BY yr DESC, mo DESC`
    );

    const { yr: activeYear, mo: activeMonth } = getActiveCutoffPeriod();
    const exists = rows.some(
      (row) => Number(row.yr) === activeYear && Number(row.mo) === activeMonth
    );
    if (!exists) {
      rows.push({ yr: activeYear, mo: activeMonth });
      rows.sort((a, b) => Number(b.yr) - Number(a.yr) || Number(b.mo) - Number(a.mo));
    }

    return res.json({
      periods: rows.map((row) => ({
        yr: Number(row.yr),
        mo: Number(row.mo),
      })),
    });
  } catch (err) {
    console.error('[posDashboard/getAvailablePeriods]', err.message);
    return res.status(500).json({ message: 'Gagal mengambil data periode POS' });
  }
};

export const getDashboardData = async (req, res) => {
  const { filterType, year, month, startDate, endDate } = req.query;

  try {
    const period = resolvePeriod(filterType || 'bulan', {
      year,
      month,
      startDate,
      endDate,
    });
    const { date_start, date_end } = period;

    const [summaryRows] = await cleanoxPool.query(
      `SELECT
        COUNT(*) AS total_transactions,
        SUM(CASE WHEN status <> 'Cancelled' THEN final_amount ELSE 0 END) AS total_revenue,
        SUM(CASE WHEN status <> 'Cancelled' AND payment_status IN ('lunas', 'dp') THEN LEAST(paid_amount, final_amount) ELSE 0 END) AS lunas_revenue,
        SUM(CASE WHEN status <> 'Cancelled' AND COALESCE(payment_status, '') <> 'lunas' THEN GREATEST(final_amount - paid_amount, 0) ELSE 0 END) AS belum_lunas_revenue,
        SUM(CASE WHEN status = 'Scheduled' THEN 1 ELSE 0 END) AS incoming_transactions,
        SUM(CASE WHEN status = 'In_Progress' THEN 1 ELSE 0 END) AS active_transactions,
        SUM(CASE WHEN status = 'Completed' THEN 1 ELSE 0 END) AS completed_transactions,
        SUM(CASE WHEN status = 'Cancelled' THEN 1 ELSE 0 END) AS cancelled_transactions
       FROM tr_transactions
       WHERE DATE(COALESCE(payment_settled_date, service_date)) BETWEEN ? AND ?`,
      [date_start, date_end]
    );

    const summaryRow = summaryRows[0] || {};
    const totalRevenue = Number(summaryRow.total_revenue || 0);
    const lunasRevenue = Number(summaryRow.lunas_revenue || 0);
    const nonCancelledCount =
      Number(summaryRow.total_transactions || 0) - Number(summaryRow.cancelled_transactions || 0);
    const avgPerTransaction =
      nonCancelledCount > 0 ? totalRevenue / nonCancelledCount : 0;

    const [trendRows] = await cleanoxPool.query(
      `SELECT
        DATE(COALESCE(payment_settled_date, service_date)) AS tanggal,
        SUM(LEAST(paid_amount, final_amount)) AS sales,
        COUNT(*) AS count
       FROM tr_transactions
       WHERE DATE(COALESCE(payment_settled_date, service_date)) BETWEEN ? AND ?
         AND status <> 'Cancelled'
         AND COALESCE(payment_status, 'belum_lunas') IN ('lunas', 'dp')
       GROUP BY DATE(COALESCE(payment_settled_date, service_date))
       ORDER BY tanggal`,
      [date_start, date_end]
    );

    const [statusRows] = await cleanoxPool.query(
      `SELECT
        status,
        COUNT(*) AS total,
        SUM(final_amount) AS revenue
       FROM tr_transactions
       WHERE DATE(COALESCE(payment_settled_date, service_date)) BETWEEN ? AND ?
       GROUP BY status
       ORDER BY total DESC`,
      [date_start, date_end]
    );

    const [categoryRows] = await cleanoxPool.query(
      `SELECT
        COALESCE(c.name, 'Lainnya') AS category_name,
        COUNT(i.id) AS total_items,
        SUM(i.line_total) AS revenue
       FROM tr_transaction_items i
       INNER JOIN tr_transactions t ON t.id = i.transaction_id
       INNER JOIN mst_services s ON s.id = i.service_id
       LEFT JOIN mst_category c ON c.id = s.category_id
       WHERE t.status <> 'Cancelled'
         AND DATE(COALESCE(t.payment_settled_date, t.service_date)) BETWEEN ? AND ?
       GROUP BY COALESCE(c.name, 'Lainnya')
       ORDER BY revenue DESC`,
      [date_start, date_end]
    );

    const [detailRows] = await cleanoxPool.query(
      `SELECT
        t.id,
        t.transaction_no,
        t.customer_name,
        t.customer_phone,
        t.service_date,
        t.payment_settled_date,
        DATE(COALESCE(t.payment_settled_date, t.service_date)) AS omzet_date,
        t.status,
        t.final_amount,
        t.payment_method_id,
        t.payment_status,
        t.paid_amount,
        pm.label AS payment_method_label,
        pm.\`group\` AS payment_method_group,
        GROUP_CONCAT(DISTINCT s.name ORDER BY s.name SEPARATOR ', ') AS daftar_item,
        COUNT(DISTINCT a.id) AS total_workers,
        (
          EXISTS (
            SELECT 1 FROM tr_tracking tk
            WHERE tk.transaction_id = t.id AND tk.title = 'Jadwal dipindah'
          )
          OR EXISTS (
            SELECT 1 FROM tr_transaction_schedule_changes sc
            WHERE sc.transaction_id = t.id AND sc.action_type = 'reschedule'
          )
        ) AS is_rescheduled
       FROM tr_transactions t
       LEFT JOIN mst_payment_method pm ON pm.id = t.payment_method_id
       LEFT JOIN tr_transaction_items i ON i.transaction_id = t.id
       LEFT JOIN mst_services s ON s.id = i.service_id
       LEFT JOIN tr_worker_assignments a ON a.transaction_id = t.id
       WHERE DATE(COALESCE(t.payment_settled_date, t.service_date)) BETWEEN ? AND ?
       GROUP BY
         t.id,
         t.transaction_no,
         t.customer_name,
         t.customer_phone,
         t.service_date,
         t.payment_settled_date,
         t.status,
         t.final_amount,
         t.payment_method_id,
         t.payment_status,
         t.paid_amount,
         pm.label,
         pm.\`group\`
       ORDER BY DATE(COALESCE(t.payment_settled_date, t.service_date)) DESC, t.id DESC`,
      [date_start, date_end]
    );

    const [paymentMethodRows] = await cleanoxPool.query(
      `SELECT
        method_group,
        total,
        revenue
       FROM (
         SELECT
           COALESCE(pm.\`group\`, 'Belum diisi') AS method_group,
           COUNT(*) AS total,
           SUM(t.final_amount) AS revenue
         FROM tr_transactions t
         LEFT JOIN mst_payment_method pm ON pm.id = t.payment_method_id
         WHERE t.status <> 'Cancelled'
           AND DATE(COALESCE(t.payment_settled_date, t.service_date)) BETWEEN ? AND ?
         GROUP BY COALESCE(pm.\`group\`, 'Belum diisi')
       ) AS payment_method_agg
       ORDER BY FIELD(method_group, 'Tunai', 'Transfer Bank', 'EDC', 'QRIS', 'E-Payment', 'Collaboration', 'Compensation', 'Belum diisi'), method_group`,
      [date_start, date_end]
    );

    const [paymentStatusRows] = await cleanoxPool.query(
      `SELECT
        COALESCE(t.payment_status, 'belum_lunas') AS payment_status,
        COUNT(*) AS total,
        SUM(t.final_amount) AS revenue
       FROM tr_transactions t
       WHERE t.status <> 'Cancelled'
         AND DATE(COALESCE(t.payment_settled_date, t.service_date)) BETWEEN ? AND ?
       GROUP BY COALESCE(t.payment_status, 'belum_lunas')`,
      [date_start, date_end]
    );

    let targetNominal = 0;
    try {
      if (filterType === 'tahun' && period.year) {
        const [targetRows] = await cleanoxPool.query(
          `SELECT COALESCE(SUM(nominal), 0) AS target_nominal
           FROM mst_target_cleanox
           WHERE tahun = ?`,
          [period.year]
        );
        targetNominal = Number(targetRows[0]?.target_nominal || 0);
      } else if (period.year && period.month) {
        const [targetRows] = await cleanoxPool.query(
          `SELECT COALESCE(SUM(nominal), 0) AS target_nominal
           FROM mst_target_cleanox
           WHERE tahun = ? AND bulan = ?`,
          [period.year, period.month]
        );
        targetNominal = Number(targetRows[0]?.target_nominal || 0);
      }
    } catch (targetErr) {
      console.warn('[posDashboard/target-query-warn]', targetErr.message);
    }

    // Realisasi target bulanan menggunakan omzet lunas kas (selaras SuperApp)
    const realisasiRevenue = lunasRevenue;
    const targetPct =
      targetNominal > 0 ? Number(((realisasiRevenue / targetNominal) * 100).toFixed(2)) : 0;

    return res.json({
      period: {
        ...period,
        date_start,
        date_end,
      },
      summary: {
        total_transactions: Number(summaryRow.total_transactions || 0),
        total_revenue: totalRevenue,
        lunas_revenue: lunasRevenue,
        belum_lunas_revenue: Number(summaryRow.belum_lunas_revenue || 0),
        incoming_transactions: Number(summaryRow.incoming_transactions || 0),
        active_transactions: Number(summaryRow.active_transactions || 0),
        completed_transactions: Number(summaryRow.completed_transactions || 0),
        cancelled_transactions: Number(summaryRow.cancelled_transactions || 0),
        avg_per_transaction: Number(avgPerTransaction.toFixed(2)),
      },
      statusBreakdown: statusRows.map((row) => ({
        status: row.status,
        total: Number(row.total || 0),
        revenue: Number(row.revenue || 0),
      })),
      categoryBreakdown: categoryRows.map((row) => ({
        category_name: row.category_name,
        total_items: Number(row.total_items || 0),
        revenue: Number(row.revenue || 0),
      })),
      paymentMethodBreakdown: paymentMethodRows.map((row) => ({
        method_group: row.method_group,
        total: Number(row.total || 0),
        revenue: Number(row.revenue || 0),
      })),
      paymentStatusBreakdown: paymentStatusRows.map((row) => ({
        payment_status: row.payment_status,
        total: Number(row.total || 0),
        revenue: Number(row.revenue || 0),
      })),
      trends: trendRows.map((row) => ({
        tanggal: row.tanggal,
        sales: Number(row.sales || 0),
        count: Number(row.count || 0),
      })),
      target: {
        target_nominal: targetNominal,
        realisasi: realisasiRevenue,
        persen: targetPct,
      },
      details: detailRows.map((row) => ({
        id: row.id,
        transaction_no: row.transaction_no,
        customer_name: row.customer_name,
        customer_phone: row.customer_phone || null,
        service_date: row.service_date,
        payment_settled_date: row.payment_settled_date ? String(row.payment_settled_date).slice(0, 10) : null,
        omzet_date: row.omzet_date ? String(row.omzet_date).slice(0, 10) : null,
        status: row.status,
        final_amount: Number(row.final_amount || 0),
        daftar_item: row.daftar_item || '—',
        total_workers: Number(row.total_workers || 0),
        payment_method_id:
          row.payment_method_id == null ? null : Number(row.payment_method_id),
        payment_status: row.payment_status || 'belum_lunas',
        paid_amount: Number(row.paid_amount || 0),
        payment_method_label: row.payment_method_label || null,
        payment_method_group: row.payment_method_group || null,
        is_rescheduled: Boolean(Number(row.is_rescheduled || 0)),
      })),
    });
  } catch (err) {
    console.error('[posDashboard/getDashboardData]', err.message);
    return res.status(500).json({
      message: err.message || 'Gagal mengambil data dashboard POS',
    });
  }
};
