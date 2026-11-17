export const COLLABORATION_METHOD_GROUP = 'Collaboration';
export const COMPENSATION_METHOD_GROUP = 'Compensation';
/** Porsi harga layanan yang dipotong saat metode Compensation. */
export const COMPENSATION_RATE = 0.5;

export const PAYMENT_METHOD_GROUP_ORDER = [
  'Tunai',
  'Transfer Bank',
  'EDC',
  'QRIS',
  'E-Payment',
  'Collaboration',
  'Compensation',
];

/**
 * @param {string|{group?: string, method_group?: string}|null|undefined} rowOrGroup
 * @param {string} expectedGroup
 */
function matchesMethodGroup(rowOrGroup, expectedGroup) {
  if (rowOrGroup == null) return false;
  if (typeof rowOrGroup === 'string') {
    return rowOrGroup === expectedGroup;
  }
  const group = rowOrGroup.method_group ?? rowOrGroup.group ?? null;
  return group === expectedGroup;
}

export function isCollaborationMethod(rowOrGroup) {
  return matchesMethodGroup(rowOrGroup, COLLABORATION_METHOD_GROUP);
}

export function isCompensationMethod(rowOrGroup) {
  return matchesMethodGroup(rowOrGroup, COMPENSATION_METHOD_GROUP);
}

/** Prefer known groups; unknown DB groups sort after (by id). */
export function paymentMethodGroupFieldSql(columnExpression = '`group`') {
  const placeholders = PAYMENT_METHOD_GROUP_ORDER.map((g) => `'${g}'`).join(', ');
  return `CASE WHEN FIELD(${columnExpression}, ${placeholders}) = 0 THEN 999 ELSE FIELD(${columnExpression}, ${placeholders}) END`;
}
