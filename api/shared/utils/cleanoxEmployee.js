import { aloraPool } from '../db/cleanox.js';

const CLEANOX_COMPANY_ID = 3;

// Karyawan Cleanox yang masih aktif; data karyawan ada di database Alora (mst_employee).
export async function findActiveCleanoxEmployee(employeeId) {
  const [rows] = await aloraPool.query(
    `SELECT employee_id, full_name
       FROM mst_employee
      WHERE employee_id = ? AND company_id = ? AND is_deleted = 0 AND exit_date IS NULL
      LIMIT 1`,
    [employeeId, CLEANOX_COMPANY_ID]
  );
  return rows[0] || null;
}
