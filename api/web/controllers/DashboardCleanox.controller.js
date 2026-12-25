import { cleanoxPool } from '../../shared/db/cleanox.js';
import { buildCleanoxNotaDetails, buildCleanoxOnly, buildDailyTrends, buildOutletPerformance } from '../../shared/utils/dashboardCleanoxMetrics.js';
import {
    loadPeriodsAndOutlets,
    loadPosPayments,
    loadWaschenCustomerOrders,
    loadWaschenPayments,
    loadWaschenTargets,
    loadWaschenTopups,
} from '../queries/dashboardCleanoxQueries.js';

function getJakartaDate() {
    const now = new Date();
    const jktOffset = 7 * 60; // UTC+7 in minutes
    return new Date(now.getTime() + (jktOffset + now.getTimezoneOffset()) * 60 * 1000);
}

function formatDate(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

export const getAvailablePeriods = async (req, res) => {
    try {
        const { periods: rows, outlets } = await loadPeriodsAndOutlets();

        const jktTime = getJakartaDate();
        const jktDate = jktTime.getDate();
        const jktMonth = jktTime.getMonth() + 1;
        const jktYear = jktTime.getFullYear();

        let activeMonth, activeYear;
        if (jktDate >= 26) {
            if (jktMonth === 12) {
                activeMonth = 1;
                activeYear = jktYear + 1;
            } else {
                activeMonth = jktMonth + 1;
                activeYear = jktYear;
            }
        } else {
            activeMonth = jktMonth;
            activeYear = jktYear;
        }

        const exists = rows.some(r => Number(r.yr) === activeYear && Number(r.mo) === activeMonth);
        if (!exists) {
            rows.push({ yr: activeYear, mo: activeMonth });
            rows.sort((a, b) => b.yr - a.yr || b.mo - a.mo);
        }

        return res.json({ periods: rows, outlets });
    } catch (err) {
        console.error('[dashboardCleanox/getAvailablePeriods]', err.message);
        return res.status(500).json({ message: 'Gagal mengambil data periode', error: err.message });
    }
};

export const getDashboardData = async (req, res) => {
    const { filterType, year, month, startDate, endDate } = req.query;

    let date_start, date_end;
    let target_start_ym, target_end_ym;
    let Y = null, M = null;

    if (filterType === 'rentang') {
        if (!startDate || !endDate) {
            return res.status(400).json({ message: 'Parameter startDate dan endDate wajib diisi untuk filter rentang' });
        }
        date_start = startDate;
        date_end = endDate;

        const startD = new Date(startDate);
        const endD = new Date(endDate);
        target_start_ym = startD.getFullYear() * 100 + (startD.getMonth() + 1);
        target_end_ym = endD.getFullYear() * 100 + (endD.getMonth() + 1);
    } else if (filterType === 'tahun') {
        if (!year) {
            return res.status(400).json({ message: 'Parameter year wajib diisi untuk filter tahun' });
        }
        Y = parseInt(year, 10);
        if (isNaN(Y)) {
            return res.status(400).json({ message: 'Format year tidak valid' });
        }
        date_start = `${Y}-01-01`;
        date_end = `${Y}-12-31`;
        target_start_ym = Y * 100 + 1;
        target_end_ym = Y * 100 + 12;
    } else {
        // default / 'bulan' (billing period)
        if (!year || !month) {
            return res.status(400).json({ message: 'Parameter year dan month wajib diisi' });
        }

        Y = parseInt(year, 10);
        M = parseInt(month, 10);
        if (isNaN(Y) || isNaN(M) || M < 1 || M > 12) {
            return res.status(400).json({ message: 'Format year atau month tidak valid' });
        }

        let startYear = Y;
        let startMonth = M - 1;
        if (startMonth === 0) {
            startMonth = 12;
            startYear = Y - 1;
        }
        date_start = `${startYear}-${String(startMonth).padStart(2, '0')}-26`;
        date_end = `${Y}-${String(M).padStart(2, '0')}-25`;
        target_start_ym = Y * 100 + M;
        target_end_ym = Y * 100 + M;
    }

    // Parse selected outlets
    let selectedOutlets = [];
    if (req.query.outlets) {
        if (Array.isArray(req.query.outlets)) {
            selectedOutlets = req.query.outlets;
        } else if (typeof req.query.outlets === 'string') {
            selectedOutlets = req.query.outlets.split(',').map(s => s.trim()).filter(Boolean);
        }
    }

    const todayJktStr = formatDate(getJakartaDate());

    let as_of_date = date_end;
    if (todayJktStr >= date_start && todayJktStr <= date_end) {
        as_of_date = todayJktStr;
    }

    try {
        const [payments, topups, targets, orders, posPayments] = await Promise.all([
            loadWaschenPayments(date_start, date_end),
            loadWaschenTopups(date_start, date_end),
            loadWaschenTargets(target_start_ym, target_end_ym),
            loadWaschenCustomerOrders(date_start, as_of_date),
            loadPosPayments(date_start, date_end),
        ]);

        const period = { date_start, date_end, as_of_date };
        const performanceRows = buildOutletPerformance({ payments, topups, targets, orders, period });
        const detailRows = buildCleanoxNotaDetails(payments);
        const { total: dailyTotalRows, waschenOnly: dailyWaschenOnlyRows } = buildDailyTrends(payments, topups, as_of_date);
        const { rows: cleanoxOnlyBreakdownRows, details: cleanoxOnlyDetailsRows } = buildCleanoxOnly(posPayments);

        // Filter outputs based on selectedOutlets in JavaScript
        let performanceFiltered = performanceRows;
        let detailsFiltered = detailRows;
        let dailyTotalFiltered = dailyTotalRows;
        let dailyWaschenFiltered = dailyWaschenOnlyRows;
        // Cleanox Only tidak disaring: POS tidak menyimpan cabang Waschen
        const cleanoxOnlyBreakdownFiltered = cleanoxOnlyBreakdownRows;
        const cleanoxOnlyDetailsFiltered = cleanoxOnlyDetailsRows;

        if (selectedOutlets.length > 0) {
            performanceFiltered = performanceRows.filter(row => selectedOutlets.includes(row.outlet));
            detailsFiltered = detailRows.filter(row => selectedOutlets.includes(row.outlet));
            dailyTotalFiltered = dailyTotalRows.filter(row => selectedOutlets.includes(row.outlet));
            dailyWaschenFiltered = dailyWaschenOnlyRows.filter(row => selectedOutlets.includes(row.outlet));
        }

        // Aggregate daily trends by date after filtering
        const dailyTotalAggregatedMap = {};
        dailyTotalFiltered.forEach(row => {
            const dateStr = row.tanggal instanceof Date ? row.tanggal.toISOString().split('T')[0] : String(row.tanggal);
            if (!dailyTotalAggregatedMap[dateStr]) {
                dailyTotalAggregatedMap[dateStr] = { tanggal: dateStr, sales: 0 };
            }
            dailyTotalAggregatedMap[dateStr].sales += Number(row.sales || 0);
        });
        const dailyTotalAggregated = Object.values(dailyTotalAggregatedMap).sort((a, b) => new Date(a.tanggal) - new Date(b.tanggal));

        const dailyWaschenAggregatedMap = {};
        dailyWaschenFiltered.forEach(row => {
            const dateStr = row.tanggal instanceof Date ? row.tanggal.toISOString().split('T')[0] : String(row.tanggal);
            if (!dailyWaschenAggregatedMap[dateStr]) {
                dailyWaschenAggregatedMap[dateStr] = { tanggal: dateStr, sales: 0 };
            }
            dailyWaschenAggregatedMap[dateStr].sales += Number(row.sales || 0);
        });
        const dailyWaschenAggregated = Object.values(dailyWaschenAggregatedMap).sort((a, b) => new Date(a.tanggal) - new Date(b.tanggal));

        // Compute summary KPIs dynamically
        const total_nota = detailsFiltered.length;
        const total_omzet = detailsFiltered.reduce((sum, r) => sum + Number(r.nominal_bayar || 0), 0);
        const jatah_70 = total_omzet * 0.70;
        const jatah_30 = total_omzet * 0.30;
        const avg_per_nota = total_nota > 0 ? total_omzet / total_nota : 0;
        const summary = { total_nota, total_omzet, jatah_70, jatah_30, avg_per_nota };

        // Compute cashier leaderboard dynamically
        const cashierMap = {};
        detailsFiltered.forEach(row => {
            const key = (row.pembuat_nota || '').trim() || 'Tidak Diketahui';
            if (!cashierMap[key]) {
                cashierMap[key] = {
                    pembuat_nota: key,
                    total_nota: 0,
                    total_omzet: 0,
                    jatah_waschen: 0
                };
            }
            cashierMap[key].total_nota += 1;
            cashierMap[key].total_omzet += Number(row.nominal_bayar || 0);
            cashierMap[key].jatah_waschen = cashierMap[key].total_omzet * 0.30;
        });
        const cashierRows = Object.values(cashierMap).sort((a, b) => b.total_nota - a.total_nota || b.total_omzet - a.total_omzet);

        // Compute cleanox-only totals for grand total row
        const cleanoxTotalTunai = cleanoxOnlyBreakdownFiltered.reduce((s, r) => s + Number(r.tunai || 0), 0);
        const cleanoxTotalNonTunai = cleanoxOnlyBreakdownFiltered.reduce((s, r) => s + Number(r.non_tunai || 0), 0);
        const cleanoxTotalAll = cleanoxOnlyBreakdownFiltered.reduce((s, r) => s + Number(r.total || 0), 0);

        // Realisasi Target = Total Cleanox Only + Jatah 70% Cleanox dari Waschen
        // jatah_70 is total_omzet (Waschen) * 0.70 computed earlier
        const cleanoxRealisasiTotal = cleanoxTotalAll + jatah_70;

        // Query mst_target_cleanox from cleanoxPool (different DB)
        let cleanoxTargetNominal = 0;
        try {
            let targetSql = `SELECT COALESCE(SUM(nominal), 0) AS target_nominal FROM mst_target_cleanox WHERE (tahun * 100 + bulan) BETWEEN ? AND ?`;
            const targetParams = [target_start_ym, target_end_ym];

            // If specific outlets selected, sum only those outlets' targets; otherwise sum all (outlet IS NULL = global)
            if (selectedOutlets.length > 0) {
                const placeholders = selectedOutlets.map(() => '?').join(',');
                targetSql += ` AND (outlet IN (${placeholders}) OR outlet IS NULL OR outlet = '')`;
                targetParams.push(...selectedOutlets);
            }

            const [targetRows] = await cleanoxPool.query(targetSql, targetParams);
            cleanoxTargetNominal = Number(targetRows[0]?.target_nominal || 0);
        } catch (targetErr) {
            console.warn('[dashboardCleanox/target-query-warn]', targetErr.message);
        }

        const cleanoxTargetPct = cleanoxTargetNominal > 0
            ? (cleanoxRealisasiTotal / cleanoxTargetNominal) * 100
            : 0;

        return res.json({
            period: {
                year: Y,
                month: M,
                date_start,
                date_end,
                as_of_date,
                target_start_ym,
                target_end_ym,
            },
            performance: performanceFiltered,
            details: detailsFiltered,
            summary,
            cashier: cashierRows,
            trends: {
                total: dailyTotalAggregated,
                waschenOnly: dailyWaschenAggregated
            },
            cleanoxOnlyBreakdown: {
                rows: cleanoxOnlyBreakdownFiltered.map(r => ({
                    outlet: r.outlet,
                    tunai: Number(r.tunai || 0),
                    non_tunai: Number(r.non_tunai || 0),
                    total: Number(r.total || 0),
                })),
                grand_total: {
                    tunai: cleanoxTotalTunai,
                    non_tunai: cleanoxTotalNonTunai,
                    total: cleanoxTotalAll,
                },
                details: cleanoxOnlyDetailsFiltered.map(r => ({
                    no_nota: r.no_nota,
                    customer_nama: r.customer_nama,
                    outlet: r.outlet,
                    waktu_pembayaran: r.waktu_pembayaran,
                    jenis_bayar: r.jenis_bayar,
                    nominal_bayar: Number(r.nominal_bayar || 0),
                    daftar_item: r.daftar_item || '—'
                }))
            },
            cleanoxTarget: {
                target_nominal: cleanoxTargetNominal,
                realisasi: cleanoxRealisasiTotal,
                cleanox_only_total: cleanoxTotalAll,
                jatah_70_waschen: jatah_70,
                persen: Number(cleanoxTargetPct.toFixed(2)),
            }
        });

    } catch (err) {
        console.error('[dashboardCleanox/getDashboardData]', err.message);
        return res.status(500).json({ message: 'Gagal mengambil data dashboard', error: err.message });
    }
};
