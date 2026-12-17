import { useState } from 'react';
import api from '@shared/utils/api.js';
import { compressImageClient } from '@shared/utils/clientImageCompressor.js';

const ACTIVE_STATUSES = ['Assigned', 'In_Schedule', 'On_Progress'];
const PHOTO_KINDS = [
  { kind: 'before', label: 'Before' },
  { kind: 'after', label: 'After' },
];
const INPUT_CLASS = 'mt-1 block w-full rounded-xl border border-slate-200 px-3 py-2 text-sm';
const BUTTON_CLASS =
  'rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50';

/** ISO timestamp → value for <input type="datetime-local"> in WIB. */
function toWibInputValue(value) {
  if (!value) return '';
  return new Date(new Date(value).getTime() + 7 * 3600 * 1000).toISOString().slice(0, 16);
}

/** Backup for a daily worker who cannot update the job: the admin fills it on their behalf. */
export default function PosWorkerAssistPanel({ transactionId, assignments, items, previewMap, onChanged }) {
  const [isOpen, setIsOpen] = useState(false);
  const [selectedId, setSelectedId] = useState(null);
  const [startedAt, setStartedAt] = useState('');
  const [completedAt, setCompletedAt] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const activeAssignments = (assignments || []).filter((row) =>
    ACTIVE_STATUSES.includes(row.assignment_status)
  );
  if (activeAssignments.length === 0) return null;

  const assignment =
    activeAssignments.find((row) => row.id === selectedId) || activeAssignments[0];
  const assistUrl = `/pos-transactions/${transactionId}/assignments/${assignment.id}/assist`;
  const startValue = startedAt || toWibInputValue(assignment.started_at);

  const run = async (request) => {
    setBusy(true);
    setMessage('');
    try {
      const { data } = await request();
      setMessage(data.message);
      await onChanged();
    } catch (error) {
      setMessage(error.response?.data?.message || 'Gagal menyimpan');
    } finally {
      setBusy(false);
    }
  };

  const uploadPhoto = (path, fieldName, event, fields = {}) => {
    const input = event.target;
    const file = input.files?.[0];
    if (!file) return;
    run(async () => {
      const formData = new FormData();
      Object.entries(fields).forEach(([key, value]) => formData.append(key, value));
      formData.append(fieldName, await compressImageClient(file));
      return api.post(`${assistUrl}/${path}`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
    });
    input.value = '';
  };

  const handleComplete = () => {
    if (!window.confirm(`Selesaikan tugas atas nama ${assignment.employee_name}?`)) return;
    run(() => api.post(`${assistUrl}/complete`, { started_at: startValue, completed_at: completedAt }));
  };

  if (!isOpen) {
    return (
      <button type="button" className={BUTTON_CLASS} onClick={() => setIsOpen(true)}>
        Kendala worker? Isi oleh admin
      </button>
    );
  }

  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-4 space-y-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-semibold text-slate-900">Isi oleh admin (cadangan)</p>
        <button type="button" className={BUTTON_CLASS} onClick={() => setIsOpen(false)}>
          Tutup
        </button>
      </div>

      <label className="block text-sm text-slate-600">
        Atas nama worker
        <select
          className={INPUT_CLASS}
          value={assignment.id}
          onChange={(event) => {
            setSelectedId(Number(event.target.value));
            setStartedAt('');
            setMessage('');
          }}
        >
          {activeAssignments.map((row) => (
            <option key={row.id} value={row.id}>
              {row.employee_name} • {row.assignment_status}
            </option>
          ))}
        </select>
      </label>

      {message && <p role="status" className="text-sm font-semibold text-slate-800">{message}</p>}

      {assignment.assignment_status === 'Assigned' && (
        <button type="button" className={BUTTON_CLASS} disabled={busy} onClick={() => run(() => api.post(`${assistUrl}/accept`))}>
          Terima tugas
        </button>
      )}

      {assignment.assignment_status === 'In_Schedule' && (
        <div className="space-y-3">
          <label className="block text-sm text-slate-600">
            Jam mulai sebenarnya (WIB)
            <input type="datetime-local" className={INPUT_CLASS} value={startValue} onChange={(event) => setStartedAt(event.target.value)} />
          </label>
          <label className="block text-sm text-slate-600">
            Foto bukti kedatangan (memilih foto langsung memulai pengerjaan)
            <input
              type="file"
              accept="image/*"
              className={INPUT_CLASS}
              disabled={busy || !startValue}
              onChange={(event) => uploadPhoto('start', 'arrival_photo', event, { started_at: startValue })}
            />
          </label>
        </div>
      )}

      {assignment.assignment_status === 'On_Progress' && (
        <div className="space-y-4">
          {(items || []).map((item) => (
            <div key={item.id} className="rounded-xl border border-slate-200 bg-white p-3 space-y-3">
              <p className="text-sm font-semibold text-slate-900">{item.service_name}</p>
              {PHOTO_KINDS.map(({ kind, label }) => (
                <div key={kind} className="space-y-2">
                  <label className="block text-sm text-slate-600">
                    Tambah foto {label}
                    <input
                      type="file"
                      accept="image/*"
                      className={INPUT_CLASS}
                      disabled={busy}
                      onChange={(event) =>
                        uploadPhoto(`${kind}-photo`, `${kind}_photo`, event, { transaction_item_id: item.id })
                      }
                    />
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {(item.evidence?.[`${kind}_photos`] || []).map((photo, index) => (
                      <figure key={photo.id} className="w-24 space-y-1">
                        <img
                          src={previewMap[`item-${item.id}-${kind}-${photo.id}`]}
                          alt={`${label} ${index + 1}`}
                          className="h-24 w-24 rounded-lg border border-slate-200 object-cover"
                        />
                        <button
                          type="button"
                          className="text-xs font-semibold text-rose-600"
                          disabled={busy}
                          onClick={() => {
                            if (!window.confirm('Hapus foto ini?')) return;
                            run(() => api.delete(`${assistUrl}/photos/${photo.id}`));
                          }}
                        >
                          Hapus
                        </button>
                      </figure>
                    ))}
                  </div>
                </div>
              ))}
              <label className="block text-sm text-slate-600">
                Catatan layanan (tersimpan saat keluar dari kolom)
                <textarea
                  key={item.evidence?.work_note || ''}
                  className={INPUT_CLASS}
                  defaultValue={item.evidence?.work_note || ''}
                  disabled={busy}
                  onBlur={(event) => {
                    const workNote = event.target.value.trim();
                    if (workNote === (item.evidence?.work_note || '')) return;
                    run(() => api.put(`${assistUrl}/items/${item.id}/work-note`, { work_note: workNote }));
                  }}
                />
              </label>
            </div>
          ))}

          <button type="button" className={BUTTON_CLASS} disabled={busy} onClick={() => run(() => api.post(`${assistUrl}/survey-external`))}>
            Tandai survey eksternal
          </button>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm text-slate-600">
              Jam mulai sebenarnya (WIB)
              <input type="datetime-local" className={INPUT_CLASS} value={startValue} onChange={(event) => setStartedAt(event.target.value)} />
            </label>
            <label className="block text-sm text-slate-600">
              Jam selesai sebenarnya (WIB)
              <input type="datetime-local" className={INPUT_CLASS} value={completedAt} onChange={(event) => setCompletedAt(event.target.value)} />
            </label>
          </div>
          <button type="button" className={BUTTON_CLASS} disabled={busy || !startValue || !completedAt} onClick={handleComplete}>
            Selesaikan tugas
          </button>
        </div>
      )}
    </div>
  );
}
