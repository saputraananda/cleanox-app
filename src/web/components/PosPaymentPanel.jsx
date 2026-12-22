import { useEffect, useState } from 'react';
import { ImagePlus, X } from 'lucide-react';
import api from '@shared/utils/api.js';
import ComplaintPicker from '@web/components/ComplaintPicker.jsx';
import PaymentMethodPicker from '@web/components/PaymentMethodPicker.jsx';
import { formatCurrency, todayKeyJakarta } from '@web/utils/posFormat.js';
import { COMPENSATION_METHOD_GROUP } from '@web/utils/posPaymentMethods.js';
import { getPaymentStatusBadge } from '@web/utils/posPaymentStatus.js';

const COMPENSATION_TEXT_MAX_LENGTH = 2000;
const COLLABORATION_GROUP = 'Collaboration';
const KIND_DP = 'dp';
const KIND_SETTLEMENT = 'pelunasan';
const KIND_LABELS = { [KIND_DP]: 'DP', [KIND_SETTLEMENT]: 'Pelunasan' };

const formatPaidDate = (dateKey) =>
  new Date(`${dateKey}T12:00:00+07:00`).toLocaleDateString('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });

function ProofThumbs({ proofs, previewMap, onOpenPreview, onDelete, disabled = false, imageClass }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      {proofs.map((photo) => (
        <div
          key={photo.id}
          className="relative overflow-hidden rounded-xl border border-slate-200 bg-slate-50"
        >
          {onDelete && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onDelete(photo.id)}
              className="absolute right-1.5 top-1.5 z-[1] inline-flex h-7 w-7 items-center justify-center rounded-full bg-black/65 text-white shadow-lg disabled:opacity-60"
              aria-label="Hapus bukti pembayaran"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          {previewMap[String(photo.id)] ? (
            <button
              type="button"
              onClick={() => onOpenPreview(previewMap[String(photo.id)], 'Bukti Pembayaran')}
              aria-label="Preview bukti pembayaran"
              className="block w-full cursor-pointer"
            >
              <img
                src={previewMap[String(photo.id)]}
                alt="Bukti pembayaran"
                className={`${imageClass} w-full object-cover`}
              />
            </button>
          ) : (
            <div className={`flex ${imageClass} w-full items-center justify-center text-xs text-slate-400`}>
              Memuat...
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * Panel pembayaran bertahap: ringkasan terbayar dan sisa, daftar pembayaran (DP dan pelunasan),
 * pembatalan beralasan, dan form tambah pembayaran.
 */
export default function PosPaymentPanel({
  transaction,
  payments = [],
  draftProofs = [],
  paymentMethods = [],
  previewMap,
  onOpenPreview,
  proofUploading,
  proofFileInputRef,
  onProofsSelected,
  onDeleteProof,
  onPaymentChanged,
  setError,
  canEdit,
  pricingPending,
}) {
  const [kind, setKind] = useState(KIND_SETTLEMENT);
  const [methodId, setMethodId] = useState('');
  const [methodGroup, setMethodGroup] = useState('');
  const [amount, setAmount] = useState('');
  const [paidDate, setPaidDate] = useState(todayKeyJakarta());
  const [allowBackdate, setAllowBackdate] = useState(false);
  const [reason, setReason] = useState('');
  const [chronology, setChronology] = useState('');
  const [complaint, setComplaint] = useState(null);
  const [saving, setSaving] = useState(false);
  const [voidingPaymentId, setVoidingPaymentId] = useState(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidSaving, setVoidSaving] = useState(false);

  const finalAmount = Number(transaction.final_amount || 0);
  const paidAmount = Number(transaction.paid_amount || 0);
  const remainingAmount = Number(transaction.remaining_amount || 0);
  const overpaidAmount = Number(transaction.overpaid_amount || 0);
  const isBundlePurchase = String(transaction.entry_kind || '') === 'bundle_purchase';
  const statusBadge = getPaymentStatusBadge(transaction.payment_status);
  const activePayments = payments.filter((payment) => !payment.voided_at);
  const canAddPayment = canEdit && (remainingAmount > 0 || activePayments.length === 0);

  const isCollaboration = methodGroup === COLLABORATION_GROUP;
  const isCompensation = methodGroup === COMPENSATION_METHOD_GROUP;
  const isExclusiveMethod = isCollaboration || isCompensation;
  const isMemberBalance =
    Number(paymentMethods.find((method) => String(method.id) === String(methodId))?.requires_member_balance) === 1;
  const effectiveKind = isExclusiveMethod || isBundlePurchase ? KIND_SETTLEMENT : kind;
  const isDp = effectiveKind === KIND_DP;
  const amountNumber = Number(amount);

  // DP dan pembelian paket tidak boleh memakai Compensation; DP juga tidak boleh Collaboration.
  const excludedGroups = [];
  if (isDp) excludedGroups.push(COLLABORATION_GROUP, COMPENSATION_METHOD_GROUP);
  if (isBundlePurchase) excludedGroups.push(COMPENSATION_METHOD_GROUP);

  useEffect(() => {
    let active = true;
    api
      .get('/pos-transactions/payment-settings')
      .then(({ data }) => active && setAllowBackdate(Boolean(data.allow_backdate_payment)))
      .catch(() => active && setAllowBackdate(false));
    return () => {
      active = false;
    };
  }, []);

  const [memberWallet, setMemberWallet] = useState(null);
  useEffect(() => {
    setMemberWallet(null);
    if (!isMemberBalance) return undefined;
    let active = true;
    api
      .get(`/pos-transactions/${transaction.id}/mywaschen-balance`)
      .then(({ data }) => active && setMemberWallet(data))
      .catch(
        (err) =>
          active && setMemberWallet({ error: err.response?.data?.message || 'Gagal memuat saldo' })
      );
    return () => {
      active = false;
    };
  }, [isMemberBalance, transaction.id, paidAmount]);
  const payAmount = isDp ? amountNumber : remainingAmount;
  const memberBalanceBlocked =
    isMemberBalance && !(memberWallet?.linked && memberWallet.balance >= payAmount);

  const settlementBlockedByPricing = !isDp && !isCollaboration && pricingPending;
  const missingProof = !isCollaboration && !isMemberBalance && draftProofs.length < 1;
  const dpAmountInvalid = isDp && !(amountNumber > 0 && amountNumber < remainingAmount);
  const compensationDetailMissing =
    isCompensation && (!reason.trim() || !chronology.trim() || !complaint);
  const submitDisabled =
    saving ||
    !methodId ||
    (allowBackdate && !paidDate) ||
    missingProof ||
    memberBalanceBlocked ||
    dpAmountInvalid ||
    compensationDetailMissing ||
    settlementBlockedByPricing;

  const handleMethodChange = (nextMethodId, _method, group) => {
    setMethodId(nextMethodId);
    setMethodGroup(group);
  };

  const handleSubmit = async () => {
    if (submitDisabled) return;
    setSaving(true);
    setError('');
    try {
      await api.post(`/pos-transactions/${transaction.id}/payments`, {
        kind: effectiveKind,
        payment_method_id: Number(methodId),
        amount: isDp ? amountNumber : undefined,
        paid_date: allowBackdate ? paidDate : undefined,
        compensation_reason: isCompensation ? reason.trim() : undefined,
        compensation_chronology: isCompensation ? chronology.trim() : undefined,
        compensation_complaint_id: isCompensation ? complaint.id : undefined,
      });
      setMethodId('');
      setMethodGroup('');
      setAmount('');
      setPaidDate(todayKeyJakarta());
      setReason('');
      setChronology('');
      setComplaint(null);
      await onPaymentChanged();
    } catch (err) {
      setError(err.response?.data?.message || 'Gagal mencatat pembayaran');
    } finally {
      setSaving(false);
    }
  };

  const handleVoid = async (paymentId) => {
    if (voidSaving || !voidReason.trim()) return;
    setVoidSaving(true);
    setError('');
    try {
      await api.post(`/pos-transactions/${transaction.id}/payments/${paymentId}/void`, {
        reason: voidReason.trim(),
      });
      setVoidingPaymentId(null);
      setVoidReason('');
      await onPaymentChanged();
    } catch (err) {
      setError(err.response?.data?.message || 'Gagal membatalkan pembayaran');
    } finally {
      setVoidSaving(false);
    }
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-4 space-y-4">
      <div>
        <p className="text-sm font-semibold text-slate-900">Pembayaran</p>
        <p className="mt-1 text-xs text-slate-500">
          Catat DP dan pelunasan. Setiap pembayaran wajib punya bukti (kecuali Collaboration dan Saldo Customer).
          Pelunasan otomatis sebesar sisa tagihan. Compensation: harga layanan 50%, alasan dan
          kronologi wajib, dan hanya sebagai pembayaran tunggal.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-4">
        <div>
          <p className="text-xs uppercase tracking-wide text-slate-400">Total tagihan</p>
          <p className="mt-1 font-semibold text-slate-900">{formatCurrency(finalAmount)}</p>
        </div>
        <div>
          <p className="text-xs uppercase tracking-wide text-slate-400">Terbayar</p>
          <p className="mt-1 font-semibold text-slate-900">{formatCurrency(paidAmount)}</p>
        </div>
        <div>
          <p className="text-xs uppercase tracking-wide text-slate-400">Sisa</p>
          <p className="mt-1 font-semibold text-slate-900">{formatCurrency(remainingAmount)}</p>
        </div>
        <div>
          <p className="text-xs uppercase tracking-wide text-slate-400">Status</p>
          <span
            className={`mt-1 inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold ${statusBadge.className}`}
          >
            {statusBadge.label}
          </span>
        </div>
      </div>
      {overpaidAmount > 0 && (
        <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          Kelebihan bayar {formatCurrency(overpaidAmount)} (total tagihan turun setelah pembayaran).
          Tidak dihitung sebagai omzet.
        </p>
      )}

      {payments.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
            Riwayat pembayaran
          </p>
          {payments.map((payment) => {
            const isVoided = Boolean(payment.voided_at);
            return (
              <div
                key={payment.id}
                className={`rounded-xl border bg-white p-3 text-sm ${
                  isVoided ? 'border-slate-200 opacity-60' : 'border-slate-200'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className={isVoided ? 'line-through' : ''}>
                    <span className="font-semibold text-slate-900">
                      {KIND_LABELS[payment.payment_kind] || payment.payment_kind}
                    </span>
                    <span className="text-slate-600">
                      {' '}
                      · {payment.method_label} · {formatPaidDate(payment.paid_date)}
                    </span>
                  </div>
                  <span className={`font-semibold text-slate-900 ${isVoided ? 'line-through' : ''}`}>
                    {formatCurrency(payment.amount)}
                  </span>
                </div>
                {isVoided ? (
                  <p className="mt-1 text-xs text-rose-700">
                    Dibatalkan: {payment.void_reason || '-'}
                  </p>
                ) : (
                  <>
                    {payment.proofs.length > 0 && (
                      <div className="mt-2 max-w-xs">
                        <ProofThumbs
                          proofs={payment.proofs}
                          previewMap={previewMap}
                          onOpenPreview={onOpenPreview}
                          imageClass="h-20"
                        />
                      </div>
                    )}
                    {canEdit &&
                      (voidingPaymentId === payment.id ? (
                        <div className="mt-2 flex flex-wrap items-end gap-2">
                          <input
                            type="text"
                            maxLength={255}
                            value={voidReason}
                            onChange={(e) => setVoidReason(e.target.value)}
                            placeholder="Alasan pembatalan (wajib)"
                            className="min-w-[200px] flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"
                          />
                          <button
                            type="button"
                            disabled={voidSaving || !voidReason.trim()}
                            onClick={() => handleVoid(payment.id)}
                            className="inline-flex h-9 items-center rounded-xl bg-rose-600 px-3 text-sm font-semibold text-white disabled:opacity-60"
                          >
                            {voidSaving ? 'Memproses...' : 'Konfirmasi batal'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setVoidingPaymentId(null);
                              setVoidReason('');
                            }}
                            className="inline-flex h-9 items-center rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700"
                          >
                            Kembali
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setVoidingPaymentId(payment.id);
                            setVoidReason('');
                          }}
                          className="mt-2 text-xs font-semibold text-rose-700 hover:text-rose-800"
                        >
                          Batalkan pembayaran
                        </button>
                      ))}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}

      {canAddPayment ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-4">
            <p className="text-sm font-semibold text-slate-900">Tambah pembayaran</p>
            {!isBundlePurchase && !isExclusiveMethod && (
              <div className="flex gap-2">
                {[KIND_DP, KIND_SETTLEMENT].map((option) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => setKind(option)}
                    className={`rounded-xl border px-3.5 py-2 text-sm font-semibold transition ${
                      kind === option
                        ? 'border-slate-900 bg-slate-900 text-white'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {KIND_LABELS[option]}
                  </button>
                ))}
              </div>
            )}
            <PaymentMethodPicker
              paymentMethods={paymentMethods}
              value={methodId}
              onChange={handleMethodChange}
              excludeGroups={excludedGroups}
            />
            {isMemberBalance && (
              <div
                className={`rounded-xl border px-3 py-2 text-sm ${
                  memberWallet && memberBalanceBlocked
                    ? 'border-rose-200 bg-rose-50 text-rose-800'
                    : 'border-emerald-200 bg-emerald-50 text-emerald-800'
                }`}
              >
                {!memberWallet && 'Memuat saldo...'}
                {memberWallet?.error}
                {memberWallet?.linked === false &&
                  'Customer belum terhubung ke MyWaschen. Hubungkan di halaman Customer.'}
                {memberWallet?.linked && (
                  <>
                    Saldo MyWaschen {memberWallet.name}: <strong>{formatCurrency(memberWallet.balance)}</strong>
                    {memberWallet.balance < payAmount && ' · saldo tidak cukup'}
                    {' · tanpa bukti'}
                  </>
                )}
              </div>
            )}
            {isCollaboration && (
              <p className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
                Collaboration · pencatatan saja · total Rp 0 · tanpa bukti
              </p>
            )}
            {isCompensation && (
              <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/70 p-3">
                <p className="text-xs font-semibold text-amber-800">
                  Compensation · harga layanan 50% (transport tetap penuh) · promo & diskon tidak
                  berlaku · bukti wajib
                </p>
                <div className="space-y-1.5">
                  <span className="text-xs font-semibold text-slate-600">Komplain (wajib)</span>
                  <ComplaintPicker value={complaint} onChange={setComplaint} />
                </div>
                <label className="block space-y-1.5">
                  <span className="text-xs font-semibold text-slate-600">Alasan (wajib)</span>
                  <textarea
                    rows={2}
                    maxLength={COMPENSATION_TEXT_MAX_LENGTH}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm"
                    placeholder="Alasan singkat pemberian Compensation"
                  />
                </label>
                <label className="block space-y-1.5">
                  <span className="text-xs font-semibold text-slate-600">Kronologi (wajib)</span>
                  <textarea
                    rows={4}
                    maxLength={COMPENSATION_TEXT_MAX_LENGTH}
                    value={chronology}
                    onChange={(e) => setChronology(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm"
                    placeholder="Kronologi kejadian secara singkat"
                  />
                </label>
              </div>
            )}
            {!isCollaboration && !isCompensation && (
              <label className="block space-y-1.5">
                <span className="text-xs font-semibold text-slate-600">Nominal</span>
                {isDp ? (
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder={`Kurang dari ${formatCurrency(remainingAmount)}`}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm"
                  />
                ) : (
                  <p className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700">
                    {formatCurrency(remainingAmount)} (sisa tagihan)
                  </p>
                )}
              </label>
            )}
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-slate-600">Tanggal pembayaran</span>
              {allowBackdate ? (
                <input
                  type="date"
                  max={todayKeyJakarta()}
                  value={paidDate}
                  onChange={(e) => setPaidDate(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm"
                />
              ) : (
                <p className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700">
                  {formatPaidDate(todayKeyJakarta())}
                </p>
              )}
            </label>
            {settlementBlockedByPricing && (
              <p className="text-xs text-amber-700">
                Pelunasan belum bisa dicatat karena total harga belum final (General Cleaning atau
                ukuran meter). DP tetap bisa dicatat.
              </p>
            )}
            {missingProof && (
              <p className="text-xs text-amber-700">Unggah bukti pembayaran dulu sebelum menyimpan.</p>
            )}
            <button
              type="button"
              disabled={submitDisabled}
              onClick={handleSubmit}
              className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
            >
              {saving ? 'Menyimpan...' : `Simpan ${KIND_LABELS[effectiveKind]}`}
            </button>
          </div>

          {!isMemberBalance && (
            <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold text-slate-900">Bukti pembayaran</p>
                  <p className="text-xs text-slate-500">
                    Lampiran untuk pembayaran yang akan disimpan · {draftProofs.length}/10
                  </p>
                </div>
                <div>
                  <input
                    ref={proofFileInputRef}
                    type="file"
                    accept="image/*"
                    multiple
                    className="hidden"
                    onChange={onProofsSelected}
                  />
                  <button
                    type="button"
                    disabled={draftProofs.length >= 10 || proofUploading}
                    onClick={() => proofFileInputRef.current?.click()}
                    className="inline-flex h-9 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-800 shadow-sm disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <ImagePlus className="h-4 w-4" />
                    {proofUploading ? 'Mengunggah...' : 'Tambah bukti'}
                  </button>
                </div>
              </div>
              {draftProofs.length === 0 ? (
                <p className="text-sm text-slate-500">Belum ada bukti yang diunggah.</p>
              ) : (
                <ProofThumbs
                  proofs={draftProofs}
                  previewMap={previewMap}
                  onOpenPreview={onOpenPreview}
                  onDelete={onDeleteProof}
                  disabled={proofUploading}
                  imageClass="h-28"
                />
              )}
            </div>
          )}
        </div>
      ) : (
        canEdit && (
          <p className="text-sm text-emerald-700">Nota sudah lunas. Tidak ada sisa tagihan.</p>
        )
      )}
    </div>
  );
}
