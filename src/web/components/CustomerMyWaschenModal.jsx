import { useEffect, useState } from 'react';
import { Link2, Search, Unlink, X } from 'lucide-react';
import api from '@shared/utils/api.js';
import BodyPortal from '@web/components/BodyPortal.jsx';
import { formatCurrency } from '@web/utils/posFormat.js';

const SEARCH_MIN_LENGTH = 2;
const SEARCH_DEBOUNCE_MS = 350;

export default function CustomerMyWaschenModal({ isOpen, onClose, customer, onUpdated }) {
  const [link, setLink] = useState(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [keyword, setKeyword] = useState('');
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [pendingCustomer, setPendingCustomer] = useState(null);

  const customerPath = `/pos-customers/${customer?.id}/mywaschen`;

  const loadLink = async () => {
    setLoading(true);
    setError('');
    try {
      const { data } = await api.get(customerPath);
      setLink(data);
    } catch (err) {
      setError(err.response?.data?.message || 'Gagal memuat hubungan MyWaschen');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen && customer?.id) loadLink();
  }, [isOpen, customer?.id]);

  useEffect(() => {
    const term = keyword.trim();
    if (!isOpen || link?.linked || term.length < SEARCH_MIN_LENGTH) {
      setResults([]);
      return undefined;
    }
    const timer = setTimeout(async () => {
      setSearching(true);
      setError('');
      try {
        const { data } = await api.get('/pos-customers/mywaschen/search', { params: { q: term } });
        setResults(data.customers || []);
      } catch (err) {
        setError(err.response?.data?.message || 'Gagal mencari customer MyWaschen');
      } finally {
        setSearching(false);
      }
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [keyword, isOpen, link?.linked]);

  const runChange = async (request, failureMessage) => {
    setSaving(true);
    setError('');
    try {
      await request();
      setPendingCustomer(null);
      setKeyword('');
      await loadLink();
      if (onUpdated) onUpdated();
    } catch (err) {
      setError(err.response?.data?.message || failureMessage);
    } finally {
      setSaving(false);
    }
  };

  const handleLink = () =>
    runChange(
      () => api.put(customerPath, { mywaschen_customer_id: pendingCustomer.id }),
      'Gagal menghubungkan customer'
    );

  const handleUnlink = () => {
    if (!window.confirm('Putuskan hubungan customer ini dengan MyWaschen?')) return;
    runChange(() => api.delete(customerPath), 'Gagal memutuskan hubungan');
  };

  if (!isOpen) return null;

  return (
    <BodyPortal>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm">
        <div
          className="relative flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-[24px] border border-slate-200 bg-white shadow-2xl"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-[12px] bg-emerald-50 text-emerald-600">
                <Link2 className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-[15px] font-extrabold text-slate-800">
                  Saldo MyWaschen: {customer?.name || 'Customer'}
                </h3>
                <p className="text-[12px] text-slate-500">
                  Hubungan ini hanya untuk saldo; data customer lain tidak disalin
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Tutup"
              className="rounded-full p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="flex-1 space-y-3 overflow-y-auto p-6">
            {error && (
              <div className="rounded-[12px] border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12.5px] text-rose-700">
                {error}
              </div>
            )}

            {loading && <p className="py-8 text-center text-[13px] text-slate-400">Memuat...</p>}

            {!loading && link?.linked && (
              <div className="space-y-3 rounded-[16px] border border-emerald-200 bg-emerald-50/40 p-4">
                {link.found ? (
                  <>
                    <p className="text-[13px] font-bold text-slate-800">{link.name}</p>
                    <p className="text-[12px] text-slate-500">{link.phone_masked || 'Nomor kosong'}</p>
                    <p className="text-[12px] text-slate-500">Saldo Member</p>
                    <p className="text-[22px] font-extrabold text-emerald-700">
                      {formatCurrency(link.member_balance)}
                    </p>
                  </>
                ) : (
                  <p className="text-[13px] text-rose-700">
                    Customer MyWaschen yang terhubung (id {link.mywaschen_customer_id}) tidak ditemukan lagi.
                  </p>
                )}
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleUnlink}
                  className="inline-flex items-center gap-1.5 rounded-[10px] border border-rose-200 bg-white px-3.5 py-1.5 text-[12px] font-bold text-rose-600 transition hover:bg-rose-50 disabled:opacity-60"
                >
                  <Unlink className="h-3.5 w-3.5" />
                  Putuskan hubungan
                </button>
              </div>
            )}

            {!loading && link && !link.linked && !pendingCustomer && (
              <>
                <label className="relative block">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={keyword}
                    onChange={(e) => setKeyword(e.target.value)}
                    placeholder="Cari nama customer MyWaschen"
                    className="w-full rounded-[12px] border border-slate-200 py-2.5 pl-9 pr-3 text-[13px] outline-none focus:border-emerald-400"
                  />
                </label>
                {searching && <p className="text-[12px] text-slate-400">Mencari...</p>}
                {!searching && keyword.trim().length >= SEARCH_MIN_LENGTH && results.length === 0 && (
                  <p className="text-[12px] text-slate-400">Tidak ada customer dengan nama itu.</p>
                )}
                <div className="space-y-2">
                  {results.map((result) => (
                    <div
                      key={result.id}
                      className="flex items-center justify-between gap-3 rounded-[12px] border border-slate-200 px-3.5 py-2.5"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-[13px] font-bold text-slate-800">{result.name}</p>
                        <p className="text-[11.5px] text-slate-500">
                          {result.phone_masked || 'Nomor kosong'}
                          {result.linked_to && ` · sudah terhubung ke ${result.linked_to.name}`}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={Boolean(result.linked_to)}
                        onClick={() => setPendingCustomer(result)}
                        className="shrink-0 rounded-[10px] bg-emerald-600 px-3 py-1.5 text-[12px] font-bold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300"
                      >
                        Hubungkan
                      </button>
                    </div>
                  ))}
                </div>
              </>
            )}

            {pendingCustomer && (
              <div className="space-y-3 rounded-[16px] border border-amber-200 bg-amber-50 p-4">
                <p className="text-[13px] font-bold text-slate-800">Hubungkan customer ini?</p>
                <p className="text-[12.5px] text-slate-700">
                  Cleanox: <strong>{customer?.name}</strong> ({customer?.phone || 'tanpa nomor'})
                  <br />
                  MyWaschen: <strong>{pendingCustomer.name}</strong> ({pendingCustomer.phone_masked || 'tanpa nomor'})
                </p>
                <p className="text-[12px] text-amber-800">
                  Saldo Member orang ini akan bisa dipakai untuk customer Cleanox di atas. Pastikan orangnya benar.
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleLink}
                    className="rounded-[10px] bg-emerald-600 px-3.5 py-1.5 text-[12px] font-bold text-white transition hover:bg-emerald-700 disabled:opacity-60"
                  >
                    {saving ? 'Menyimpan...' : 'Ya, hubungkan'}
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => setPendingCustomer(null)}
                    className="rounded-[10px] border border-slate-200 bg-white px-3.5 py-1.5 text-[12px] font-bold text-slate-600 transition hover:bg-slate-50"
                  >
                    Batal
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </BodyPortal>
  );
}
