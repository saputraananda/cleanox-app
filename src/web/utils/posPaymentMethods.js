export const COMPENSATION_METHOD_GROUP = 'Compensation';

/**
 * Derive payment method groups from API rows (mst_payment_method), preserving API order.
 * @param {Array<{ method_group?: string }>} paymentMethods
 * @returns {string[]}
 */
export function getPaymentMethodGroups(paymentMethods = []) {
  const seen = new Set();
  const groups = [];
  for (const row of paymentMethods) {
    const group = String(row?.method_group || '').trim();
    if (!group || seen.has(group)) continue;
    seen.add(group);
    groups.push(group);
  }
  return groups;
}

export function getMethodsInGroup(paymentMethods = [], group) {
  const g = String(group || '');
  return paymentMethods.filter((m) => String(m.method_group || '') === g);
}

export function getSubGroups(methodsInGroup = []) {
  const seen = new Set();
  const subGroups = [];
  for (const row of methodsInGroup) {
    const subGroup = String(row?.sub_group || '').trim();
    if (!subGroup || seen.has(subGroup)) continue;
    seen.add(subGroup);
    subGroups.push(subGroup);
  }
  return subGroups;
}

export function getMethodsInSubGroup(paymentMethods = [], group, subGroup) {
  const g = String(group || '');
  const s = String(subGroup || '');
  return paymentMethods.filter(
    (m) => String(m.method_group || '') === g && String(m.sub_group || '').trim() === s
  );
}

/** Groups with more than one active method need a sub-select (e.g. EDC). */
export function groupNeedsMethodSelect(paymentMethods = [], group) {
  return getMethodsInGroup(paymentMethods, group).length > 1;
}
