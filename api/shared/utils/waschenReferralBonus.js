const BONUS_TIERS = [
  { above: 500000, below: 750000, bonus: 25000 },
  { above: 750000, below: 1000000, bonus: 40000 },
  { above: 1000000, below: 1500000, bonus: 50000 },
  { above: 1500000, below: Infinity, bonus: 75000 },
];

/**
 * Bonus referral Waschen per nota, hanya untuk nota lunas. Batas tiap tingkat tidak inklusif:
 * nominal tepat di batas (mis. 500.000) memakai 5% yang dibulatkan ke 10.000 terdekat.
 */
export function calculateWaschenReferralBonus(finalAmount, paymentStatus) {
  if (paymentStatus !== 'lunas') return 0;
  const amount = Number(finalAmount) || 0;
  const tier = BONUS_TIERS.find(({ above, below }) => amount > above && amount < below);
  // amount / 200000 sama dengan 5% lalu dibagi 10.000, tanpa galat pecahan desimal.
  return tier ? tier.bonus : Math.round(amount / 200000) * 10000;
}
