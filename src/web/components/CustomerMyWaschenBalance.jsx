import { useEffect, useState } from 'react';
import api from '@shared/utils/api.js';
import { formatCurrency } from '@web/utils/posFormat.js';

/** Saldo Member MyWaschen customer terhubung; tidak menampilkan apa pun bila belum terhubung. */
export default function CustomerMyWaschenBalance({ customerId }) {
  const [wallet, setWallet] = useState(null);

  useEffect(() => {
    setWallet(null);
    if (!customerId) return undefined;
    let active = true;
    api
      .get(`/pos-customers/${customerId}/mywaschen`)
      .then(({ data }) => active && setWallet(data))
      .catch(() => active && setWallet({ failed: true }));
    return () => {
      active = false;
    };
  }, [customerId]);

  if (wallet?.failed) {
    return <p className="mt-1 text-[11.5px] text-rose-700">Saldo MyWaschen tidak dapat dimuat</p>;
  }
  if (!wallet?.linked || !wallet.found) return null;
  return (
    <p className="mt-1 text-[12px] font-bold text-emerald-800">
      Saldo MyWaschen: {formatCurrency(wallet.member_balance)}
    </p>
  );
}
