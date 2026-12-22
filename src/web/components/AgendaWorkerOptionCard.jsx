import { Check } from 'lucide-react';

export default function AgendaWorkerOptionCard({ worker, checked, locked = false, lockedLabel, onToggle }) {
  const stateClassName = locked
    ? 'cursor-not-allowed border-slate-200 bg-slate-50 opacity-70'
    : checked
      ? 'border-violet-300 bg-violet-50'
      : 'border-slate-200 bg-white hover:border-violet-200';

  return (
    <button
      type="button"
      disabled={locked}
      onClick={() => onToggle(worker.employee_id)}
      className={`rounded-xl border px-3 py-3 text-left ${stateClassName}`}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-semibold text-slate-900">{worker.full_name}</p>
        {checked && <Check className="h-4 w-4 text-violet-700" />}
      </div>
      <p className="text-xs text-slate-500">{worker.phone_number || '-'}</p>
      {locked && (
        <p className="mt-1 text-[11px] font-semibold text-slate-500">
          {lockedLabel || 'Terkunci'}
        </p>
      )}
      {worker.is_busy && (
        <p className="mt-1 text-[11px] font-semibold text-amber-700">
          {worker.busy_reason || 'Busy'}
        </p>
      )}
    </button>
  );
}
