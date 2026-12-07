import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Download, FileText, Receipt } from 'lucide-react';
import api from '@shared/utils/api.js';
import MobileWorkerBottomNav from '@mobile/components/MobileWorkerBottomNav.jsx';

const MONTH_NAMES = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];
const OBJECT_URL_LIFETIME_MS = 30_000;

function formatMonthLabel(payslipMonth) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(payslipMonth || ''));
  if (!match) return payslipMonth || '-';
  return `${MONTH_NAMES[Number(match[2]) - 1] || match[2]} ${match[1]}`;
}

// Pada responseType 'blob', pesan error dari server ikut terbungkus Blob.
async function readErrorMessage(error, fallbackMessage) {
  const data = error.response?.data;
  if (data instanceof Blob) {
    try {
      return JSON.parse(await data.text())?.message || fallbackMessage;
    } catch {
      return fallbackMessage;
    }
  }
  return data?.message || fallbackMessage;
}

function downloadBlob(blob, fileName) {
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), OBJECT_URL_LIFETIME_MS);
}

export default function MobileWorkerPayslipPage() {
  const navigate = useNavigate();
  const [payslips, setPayslips] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState('');
  const [downloadingId, setDownloadingId] = useState(null);

  const loadPayslips = useCallback(async () => {
    setIsLoading(true);
    setErrorMessage('');
    try {
      const { data } = await api.get('/mobile-payslip');
      setPayslips(Array.isArray(data?.items) ? data.items : []);
    } catch (error) {
      setPayslips([]);
      setErrorMessage(error.response?.data?.message || 'Gagal memuat slip gaji.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPayslips();
  }, [loadPayslips]);

  const handleDownload = async (payslip) => {
    setDownloadingId(payslip.id);
    setErrorMessage('');
    try {
      const { data } = await api.get(`/mobile-payslip/${payslip.id}/download`, { responseType: 'blob' });
      downloadBlob(data, `Slip-Gaji-${payslip.payslip_month}.pdf`);
    } catch (error) {
      setErrorMessage(await readErrorMessage(error, 'Gagal mengunduh slip gaji.'));
    } finally {
      setDownloadingId(null);
    }
  };

  return (
    <div className="min-h-[100dvh] bg-slate-100 flex justify-center">
      <div className="w-full max-w-[430px] min-h-[100dvh] bg-slate-50 flex flex-col shadow-[0_0_0_1px_rgba(0,0,0,.04),0_8px_48px_rgba(0,0,0,.08)] relative overflow-hidden">
        <header
          className="relative overflow-hidden rounded-b-[28px] flex-shrink-0 pb-4"
          style={{ background: 'linear-gradient(180deg, #163A22 0%, #20492C 58%, #295733 100%)' }}
        >
          <div
            className="absolute -top-[70px] -right-[40px] w-[200px] h-[200px] rounded-full"
            style={{ background: 'radial-gradient(circle, rgba(123,195,44,.16) 0%, transparent 70%)' }}
          />
          <div className="relative z-[1] flex items-center gap-3 px-[18px] pt-[14px]">
            <button
              type="button"
              className="w-9 h-9 rounded-[11px] bg-white/10 border border-white/12 text-white grid place-items-center flex-shrink-0"
              onClick={() => navigate('/mobile-worker')}
              aria-label="Kembali"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="flex-1 min-w-0">
              <div className="text-[10px] font-semibold tracking-[.12em] uppercase text-white/80">Karyawan Cleanox</div>
              <div className="text-[15px] font-extrabold text-white tracking-[-0.01em] truncate">Slip Gaji</div>
            </div>
            <div className="w-9 h-9 rounded-[11px] bg-white/10 border border-white/12 text-[#7BC32C] grid place-items-center flex-shrink-0">
              <Receipt className="w-4 h-4" />
            </div>
          </div>
        </header>

        <main className="flex-1 px-4 pt-5 pb-[calc(110px+env(safe-area-inset-bottom))] space-y-3">
          {errorMessage && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-[12.5px] text-rose-700 flex items-center justify-between gap-3">
              <span>{errorMessage}</span>
              <button type="button" className="font-bold underline flex-shrink-0" onClick={loadPayslips}>
                Coba lagi
              </button>
            </div>
          )}

          {isLoading ? (
            <p className="text-center text-[13px] text-slate-400 py-10">Memuat…</p>
          ) : (
            payslips.length === 0 && !errorMessage && (
              <p className="text-center text-[13px] text-slate-400 py-10">Belum ada slip gaji.</p>
            )
          )}

          {!isLoading &&
            payslips.map((payslip) => (
              <div
                key={payslip.id}
                className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3.5 shadow-sm"
              >
                <div
                  className="w-10 h-10 rounded-xl border border-pink-200/80 grid place-items-center flex-shrink-0"
                  style={{ background: 'linear-gradient(135deg, #FCE7F3 0%, #FDF2F8 100%)' }}
                >
                  <FileText className="w-5 h-5 text-pink-600" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-[14px] font-bold text-slate-800">{formatMonthLabel(payslip.payslip_month)}</p>
                  <p className="text-[11.5px] text-slate-500 truncate">{payslip.file_name}</p>
                </div>
                <button
                  type="button"
                  onClick={() => handleDownload(payslip)}
                  disabled={downloadingId === payslip.id}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#163A22] text-white text-[12px] font-bold disabled:opacity-60 flex-shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  {downloadingId === payslip.id ? 'Mengunduh…' : 'Unduh'}
                </button>
              </div>
            ))}
        </main>

        <MobileWorkerBottomNav />
      </div>
    </div>
  );
}
