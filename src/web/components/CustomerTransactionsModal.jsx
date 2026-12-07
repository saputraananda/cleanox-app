import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Receipt, X } from 'lucide-react';
import api from '@shared/utils/api.js';
import BodyPortal from '@web/components/BodyPortal.jsx';
import { formatCurrency, formatDateTimeJakarta } from '@web/utils/posFormat.js';
import { getPaymentStatusBadge } from '@web/utils/posPaymentStatus.js';

const SERVICE_MODE_LABELS = {
  home_service: 'Home Service',
  take_home: 'Take Home',
};

const toPeriodValue = ({ yr, mo }) => `${yr}-${String(mo).padStart(2, '0')}`;

const toPeriodLabel = ({ yr, mo }) =>
  `${new Date(yr, mo - 1, 1).toLocaleDateString('id-ID', { month: 'long' })} ${yr}`;

/** Tanggal murni (YYYY-MM-DD) → "26 Oktober 2026", tanpa geser zona waktu. */
const formatDateKey = (dateKey) =>
  new Date(`${dateKey}T12:00:00+07:00`).toLocaleDateString('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

export default function CustomerTransactionsModal({ isOpen, onClose, customer }) {
  // '' = periode cut off aktif (dipilih backend), 'all' = semua periode, 'YYYY-MM' = periode tertentu
  const [period, setPeriod] = useState('');
  const [result, setResult] = useState(null);

  const requestKey = `${customer?.id}|${period}`;

  useEffect(() => {
    if (!isOpen || !customer?.id) return undefined;
    let cancelled = false;
    api
      .get(`/pos-customers/${customer.id}/transactions`, { params: period ? { period } : {} })
      .then(({ data }) => {
        if (!cancelled) setResult({ key: requestKey, data, error: '' });
      })
      .catch((err) => {
        if (!cancelled) {
          setResult({
            key: requestKey,
            data: null,
            error: err.response?.data?.message || 'Gagal memuat transaksi customer',
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, customer?.id, period, requestKey]);

  if (!isOpen) return null;

  const loading = !result || result.key !== requestKey;
  const data = loading ? null : result.data;
  const error = loading ? '' : result.error;
  const selectedPeriod = period || (data ? (data.period ? toPeriodValue(data.period) : 'all') : '');

  return (
    <BodyPortal>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm"
        onClick={onClose}
      >
        <div
          className="relative flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-[24px] border border-slate-200 bg-white shadow-2xl"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
            <div>
              <h2 className="flex items-center gap-2 text-[16px] font-bold tracking-[-0.01em] text-slate-900">
                <Receipt className="h-4 w-4 text-teal-600" />
                Detail Transaksi
              </h2>
              <p className="mt-0.5 text-[13px] text-slate-500">
                {customer?.name}
                {data ? ` · ${data.total} transaksi` : ''}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-[10px] p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              aria-label="Tutup"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="space-y-1 border-b border-slate-100 px-5 py-3">
            <label className="flex items-center gap-2 text-[12px] font-semibold text-slate-600">
              Periode
              <select
                value={selectedPeriod}
                onChange={(e) => setPeriod(e.target.value)}
                disabled={!data}
                className="rounded-[12px] border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm font-medium text-slate-700 focus:border-blue-400 focus:bg-white focus:outline-none"
              >
                {!data && <option value="">Memuat...</option>}
                <option value="all">Semua periode</option>
                {(data?.periods || []).map((row) => (
                  <option key={toPeriodValue(row)} value={toPeriodValue(row)}>
                    {toPeriodLabel(row)}
                  </option>
                ))}
              </select>
            </label>
            {data?.period && (
              <p className="text-[11px] text-slate-400">
                Periode cut off: {formatDateKey(data.period.date_start)} - {formatDateKey(data.period.date_end)}
              </p>
            )}
          </div>

          <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
            {error && (
              <div className="rounded-[12px] border border-rose-200 bg-rose-50 p-3 text-[13px] text-rose-700">
                {error}
              </div>
            )}
            {loading && <div className="py-10 text-center text-[13px] text-slate-500">Memuat transaksi...</div>}
            {data && data.transactions.length === 0 && (
              <div className="py-10 text-center text-[13px] text-slate-400">Tidak ada transaksi pada periode ini</div>
            )}
            {data?.transactions.map((trx) => {
              const paymentBadge = getPaymentStatusBadge(trx.payment_status);
              return (
                <div key={trx.id} className="rounded-[16px] border border-slate-200 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <Link
                        to={`/cleanox-only/transactions/${trx.id}`}
                        className="text-[13px] font-bold text-blue-700 hover:underline"
                        aria-label="Buka detail transaksi"
                      >
                        {trx.transaction_no}
                      </Link>
                      <p className="mt-0.5 text-[12px] text-slate-500">{formatDateTimeJakarta(trx.service_date)}</p>
                    </div>
                    <p className="text-[14px] font-bold text-slate-900">{formatCurrency(trx.final_amount)}</p>
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700">
                      {SERVICE_MODE_LABELS[trx.service_mode] || trx.service_mode}
                    </span>
                    <span className="inline-flex rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700">
                      {String(trx.status).replace(/_/g, ' ')}
                    </span>
                    <span
                      className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${paymentBadge.className}`}
                    >
                      {paymentBadge.label}
                    </span>
                  </div>

                  {trx.items.length > 0 && (
                    <ul className="mt-3 space-y-1 border-t border-slate-100 pt-3">
                      {trx.items.map((item) => (
                        <li key={item.id} className="flex items-center justify-between gap-3 text-[12px] text-slate-600">
                          <span>
                            {item.service_name} · {item.qty} {item.unit_label}
                          </span>
                          <span className="whitespace-nowrap text-slate-500">{formatCurrency(item.line_total)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </BodyPortal>
  );
}
