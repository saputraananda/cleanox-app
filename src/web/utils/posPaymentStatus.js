const PAYMENT_STATUS_BADGES = {
  lunas: { label: 'Lunas', className: 'border-emerald-200 bg-emerald-50 text-emerald-700' },
  dp: { label: 'DP', className: 'border-sky-200 bg-sky-50 text-sky-700' },
  belum_lunas: { label: 'Belum lunas', className: 'border-amber-200 bg-amber-50 text-amber-700' },
};

/** Label dan kelas warna badge untuk status pembayaran (belum_lunas, dp, lunas). */
export function getPaymentStatusBadge(status) {
  return PAYMENT_STATUS_BADGES[status] || PAYMENT_STATUS_BADGES.belum_lunas;
}
