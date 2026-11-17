import { myWaschenPool } from '../db/cleanox.js';

const MAX_SEARCH_RESULTS = 30;

// Komplain yang bisa dipilih untuk Compensation: semua kecuali Archive.
const SELECTABLE_COMPLAINTS_SQL = `
  SELECT c.complaint_id, c.complaint_name, c.nota_number, o.name AS outlet_name,
         c.progress, c.submitted_at
  FROM tr_complaint c
  LEFT JOIN mst_outlet o ON o.id = c.outlet_id
  WHERE c.progress <> 'Archive'`;

function toComplaint(row) {
  return {
    id: Number(row.complaint_id),
    nota: row.nota_number || '',
    name: row.complaint_name || '',
    outlet: row.outlet_name || '',
    progress: row.progress,
    submitted_at: row.submitted_at,
  };
}

/** Cari komplain (baca-saja dari myWaschen) berdasarkan nama atau nomor nota. */
export async function searchComplaints(search) {
  const term = `%${String(search || '').trim()}%`;
  const [rows] = await myWaschenPool.query(
    `${SELECTABLE_COMPLAINTS_SQL}
       AND (c.complaint_name LIKE ? OR c.nota_number LIKE ?)
     ORDER BY c.submitted_at DESC
     LIMIT ?`,
    [term, term, MAX_SEARCH_RESULTS]
  );
  return rows.map(toComplaint);
}

/** Satu komplain yang boleh dipilih; null bila id tidak valid, tidak ditemukan, atau Archive. */
export async function findComplaintForCompensation(complaintId) {
  const id = Number(complaintId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const [rows] = await myWaschenPool.query(`${SELECTABLE_COMPLAINTS_SQL} AND c.complaint_id = ? LIMIT 1`, [id]);
  return rows[0] ? toComplaint(rows[0]) : null;
}
