import { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import api from '@shared/utils/api.js';

const REASON_MAX_LENGTH = 500;
const formatIdr = (value) => `Rp ${Number(value || 0).toLocaleString('id-ID')}`;

/** Konfirmasi hapus nota. `needsApproval` hanya untuk keterangan; keputusannya tetap di server. */
export default function PosDeleteNotaModal({ transaction, needsApproval, onClose, onDone }) {
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const closeOnEscape = (event) => {
      if (event.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [onClose, submitting]);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      const { data } = await api.post(`/pos-transactions/${transaction.id}/delete-request`, { reason });
      await onDone(data);
    } catch (err) {
      setError(err.response?.data?.message || 'Gagal menghapus nota');
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 !mt-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form
        onSubmit={handleSubmit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-nota-title"
        className="w-full max-w-md space-y-4 rounded-2xl bg-white p-5 shadow-xl"
      >
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-rose-100 text-rose-600">
            <AlertTriangle className="h-5 w-5" />
          </span>
          <div>
            <h3 id="delete-nota-title" className="text-lg font-semibold text-slate-900">
              {needsApproval ? 'Ajukan hapus nota?' : 'Hapus nota?'}
            </h3>
            <p className="text-sm text-slate-500">
              {transaction.transaction_no} • {transaction.customer_name} • {formatIdr(transaction.final_amount)}
            </p>
          </div>
        </div>

        <p
          className={`rounded-xl border px-3 py-2 text-sm ${
            needsApproval
              ? 'border-amber-200 bg-amber-50 text-amber-800'
              : 'border-rose-200 bg-rose-50 text-rose-700'
          }`}
        >
          {needsApproval
            ? 'Nota ini sudah ada pembayaran. Nota baru dihapus setelah disetujui di superapp.'
            : 'Nota langsung dihapus permanen dan tidak bisa dikembalikan.'}
        </p>

        <label className="block text-sm font-semibold text-slate-700">
          Alasan hapus
          <textarea
            autoFocus
            required
            rows={3}
            maxLength={REASON_MAX_LENGTH}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Contoh: nota dobel input"
            className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm font-normal"
          />
        </label>

        {error && <p role="alert" className="text-sm font-semibold text-rose-700">{error}</p>}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            Batal
          </button>
          <button
            type="submit"
            disabled={submitting || !reason.trim()}
            className="rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-60"
          >
            {submitting ? 'Memproses...' : needsApproval ? 'Ajukan Hapus' : 'Hapus Nota'}
          </button>
        </div>
      </form>
    </div>
  );
}
