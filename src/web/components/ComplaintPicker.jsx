import { useEffect, useState } from 'react';
import api from '@shared/utils/api.js';

const SEARCH_DEBOUNCE_MS = 300;

/**
 * Pilih satu komplain (nota, nama, cabang) dari Complaint Management.
 * `value` = komplain terpilih atau null; `onChange(komplain | null)`.
 */
export default function ComplaintPicker({ value, onChange }) {
  const [search, setSearch] = useState('');
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (value) return undefined;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setLoading(true);
      setError('');
      try {
        const response = await api.get('/pos-master/complaints', { params: { search } });
        if (!cancelled) setResults(response.data.data || []);
      } catch (err) {
        if (!cancelled) setError(err.response?.data?.message || 'Gagal memuat komplain');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [value, search]);

  if (value) {
    return (
      <div className="flex items-start justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm">
        <div>
          <p className="font-semibold text-slate-900">{value.name}</p>
          <p className="text-xs text-slate-500">
            Nota {value.nota} · {value.outlet || '-'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => onChange(null)}
          className="text-xs font-semibold text-slate-500 hover:text-slate-700"
        >
          Ganti
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <input
        type="text"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Cari nama atau nota komplain"
        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm"
      />
      {error && <p className="text-xs text-rose-700">{error}</p>}
      <div className="max-h-48 overflow-auto rounded-xl border border-slate-200 bg-white">
        {loading && <p className="px-3 py-2 text-xs text-slate-500">Memuat...</p>}
        {!loading && !error && results.length === 0 && (
          <p className="px-3 py-2 text-xs text-slate-500">Komplain tidak ditemukan.</p>
        )}
        {results.map((complaint) => (
          <button
            key={complaint.id}
            type="button"
            onClick={() => onChange(complaint)}
            className="block w-full border-b border-slate-100 px-3 py-2 text-left text-sm last:border-b-0 hover:bg-slate-50"
          >
            <span className="font-semibold text-slate-900">{complaint.name}</span>
            <span className="block text-xs text-slate-500">
              Nota {complaint.nota} · {complaint.outlet || '-'} · {complaint.progress}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
