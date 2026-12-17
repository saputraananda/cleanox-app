/**
 * Progres Take Home per unit: qty 3 pasang sepatu = 3 unit, masing-masing punya baris progres sendiri.
 * Unit dikenali dari (transaction_item_id, unit_no).
 * Nota lama punya satu baris "per nota" (transaction_item_id = 0) dan diperlakukan sebagai satu unit.
 */

import {
  hasAnyTakehomeStageFilledRow,
  isAllTakehomeStagesComplete,
  mapTakehomeProgressDto,
} from './posTakehomeStages.js';

export const MAX_UNITS_PER_ITEM = 200;

export function countItemUnits({ qty, unit_label: unitLabel } = {}) {
  const quantity = Number(qty);
  const isMeasured = /meter|^m2$|m²/i.test(String(unitLabel || '').trim());
  if (isMeasured || !Number.isInteger(quantity) || quantity < 1) return 1;
  return Math.min(quantity, MAX_UNITS_PER_ITEM);
}

export function buildTakehomeUnits(items, progressRows) {
  const progressByUnit = new Map(
    progressRows.map((row) => [`${row.transaction_item_id}-${row.unit_no}`, row])
  );
  const wholeNoteRows = progressRows.filter((row) => Number(row.transaction_item_id) === 0);
  const wholeNoteIds = new Set(wholeNoteRows.map((row) => Number(row.transaction_id)));
  const wholeNoteUnits = wholeNoteRows.map((row) => ({
    transaction_id: Number(row.transaction_id),
    transaction_item_id: 0,
    unit_no: 0,
    label: 'Semua item',
    progress: row,
  }));
  const itemUnits = items.filter((item) => !wholeNoteIds.has(Number(item.transaction_id))).flatMap((item) => {
    const unitCount = countItemUnits(item);
    return Array.from({ length: unitCount }, (_, index) => {
      const unitNo = index + 1;
      const serviceName = item.service_name || 'Layanan';
      return {
        transaction_id: Number(item.transaction_id),
        transaction_item_id: Number(item.id),
        unit_no: unitNo,
        label: unitCount > 1 ? `${serviceName} (${unitNo} dari ${unitCount})` : serviceName,
        progress: progressByUnit.get(`${item.id}-${unitNo}`) || null,
      };
    });
  });
  return [...wholeNoteUnits, ...itemUnits];
}

export async function loadTakehomeUnitsByTransactionIds(connection, transactionIds) {
  const unitsByTransaction = new Map();
  if (!transactionIds.length) return unitsByTransaction;

  const [items] = await connection.query(
    `SELECT i.id, i.transaction_id, i.qty, i.unit_label, s.name AS service_name
     FROM tr_transaction_items i
     LEFT JOIN mst_services s ON s.id = i.service_id
     WHERE i.transaction_id IN (?)
     ORDER BY i.id`,
    [transactionIds]
  );
  const [progressRows] = await connection.query(
    `SELECT * FROM tr_takehome_progress WHERE transaction_id IN (?)`,
    [transactionIds]
  );

  for (const unit of buildTakehomeUnits(items, progressRows)) {
    if (!unitsByTransaction.has(unit.transaction_id)) unitsByTransaction.set(unit.transaction_id, []);
    unitsByTransaction.get(unit.transaction_id).push(unit);
  }
  return unitsByTransaction;
}

export async function loadTakehomeUnits(connection, transactionId) {
  const unitsByTransaction = await loadTakehomeUnitsByTransactionIds(connection, [Number(transactionId)]);
  return unitsByTransaction.get(Number(transactionId)) || [];
}

/** Unit yang diminta beserta baris progresnya (dibuat bila belum ada); null bila unit bukan milik nota. */
export async function ensureTakehomeUnit(connection, transactionId, { item_id: itemId, unit_no: unitNo } = {}) {
  const findUnit = async () =>
    (await loadTakehomeUnits(connection, transactionId)).find(
      (unit) => unit.transaction_item_id === Number(itemId) && unit.unit_no === Number(unitNo)
    ) || null;

  const unit = await findUnit();
  if (!unit || unit.progress) return unit;

  await connection.query(
    `INSERT IGNORE INTO tr_takehome_progress (transaction_id, transaction_item_id, unit_no) VALUES (?, ?, ?)`,
    [transactionId, unit.transaction_item_id, unit.unit_no]
  );
  return findUnit();
}

export function areAllUnitsComplete(units = []) {
  return units.length > 0 && units.every((unit) => isAllTakehomeStagesComplete(unit.progress));
}

export function hasAnyUnitStageFilled(units = []) {
  return units.some((unit) => hasAnyTakehomeStageFilledRow(unit.progress));
}

export function mapTakehomeUnitsDto(units, options) {
  return units.map((unit) => ({
    ...mapTakehomeProgressDto(unit.progress || { transaction_id: unit.transaction_id }, options),
    transaction_item_id: unit.transaction_item_id,
    unit_no: unit.unit_no,
    label: unit.label,
  }));
}
