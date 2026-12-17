import { useEffect, useState } from 'react';
import BodyPortal from '@web/components/BodyPortal.jsx';
import { compactPhoneNumber, needsCountryConfirmation } from '@web/utils/phoneNumber.js';

const buttonClass = 'w-full rounded-[12px] border px-3 py-2.5 text-[13px] font-medium';

export function usePhoneNumberConfirm() {
  const [pending, setPending] = useState(null);

  // Resolve: nomor yang dipakai, atau null bila dibatalkan.
  const confirmPhoneNumber = (phone) => {
    if (!needsCountryConfirmation(phone)) return Promise.resolve(phone);
    return new Promise((resolve) => setPending({ phone, resolve }));
  };

  const answer = (value) => {
    pending.resolve(value);
    setPending(null);
  };

  useEffect(() => {
    if (!pending) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') answer(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [pending]);

  const indonesianNumber = pending ? `0${compactPhoneNumber(pending.phone)}` : '';

  const phoneConfirmDialog = pending && (
    <BodyPortal>
      <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/50 p-4">
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="phone-confirm-title"
          className="w-full max-w-sm space-y-3 rounded-[16px] bg-white p-5 shadow-xl"
        >
          <h2 id="phone-confirm-title" className="text-[15px] font-semibold text-slate-800">
            Nomor diawali 8
          </h2>
          <p className="text-[13px] text-slate-600">
            <strong>{pending.phone}</strong> nomor Indonesia atau luar negeri? Nomor luar negeri
            sebaiknya diawali + (contoh +81).
          </p>
          <button
            type="button"
            autoFocus
            onClick={() => answer(indonesianNumber)}
            className={`${buttonClass} border-blue-600 bg-blue-600 text-white`}
          >
            Nomor Indonesia (simpan {indonesianNumber})
          </button>
          <button
            type="button"
            onClick={() => answer(pending.phone)}
            className={`${buttonClass} border-slate-300 text-slate-700`}
          >
            Nomor luar negeri (simpan apa adanya)
          </button>
          <button
            type="button"
            onClick={() => answer(null)}
            className={`${buttonClass} border-transparent text-slate-500`}
          >
            Batal
          </button>
        </div>
      </div>
    </BodyPortal>
  );

  return { confirmPhoneNumber, phoneConfirmDialog };
}
