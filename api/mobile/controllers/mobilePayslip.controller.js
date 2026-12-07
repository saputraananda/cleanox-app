import cleanoxPool from '../../shared/db/cleanox.js';
import { findActiveCleanoxEmployee } from '../../shared/utils/cleanoxEmployee.js';
import { sendPayslipPdf } from '../../shared/utils/payslipStorage.js';

const INACTIVE_EMPLOYEE_MESSAGE = 'Slip gaji hanya tersedia untuk karyawan aktif';

// Status aktif dibaca dari database pada setiap permintaan, bukan dari token (token berlaku 7 hari).
const isWorkerActive = async (workerId) => Boolean(await findActiveCleanoxEmployee(workerId));

export const listMyPayslips = async (request, response) => {
  try {
    const workerId = request.user.id;
    if (!(await isWorkerActive(workerId))) return response.status(403).json({ message: INACTIVE_EMPLOYEE_MESSAGE });

    const [rows] = await cleanoxPool.query(
      `SELECT id, payslip_month, file_name, updated_at
         FROM tr_payslip_cleanox
        WHERE employee_id = ?
        ORDER BY payslip_month DESC`,
      [workerId]
    );
    return response.json({ items: rows });
  } catch (error) {
    console.error('[mobile-payslip] listMyPayslips', error);
    return response.status(500).json({ message: 'Gagal memuat slip gaji' });
  }
};

export const downloadMyPayslip = async (request, response) => {
  try {
    const workerId = request.user.id;
    const payslipId = Number(request.params.id);
    if (!Number.isInteger(payslipId) || payslipId <= 0) {
      return response.status(400).json({ message: 'ID slip gaji tidak valid' });
    }
    if (!(await isWorkerActive(workerId))) return response.status(403).json({ message: INACTIVE_EMPLOYEE_MESSAGE });

    // employee_id dari token ikut dalam syarat: pekerja tidak bisa membuka slip milik orang lain.
    const [[payslip]] = await cleanoxPool.query(
      'SELECT payslip_month, file_path FROM tr_payslip_cleanox WHERE id = ? AND employee_id = ? LIMIT 1',
      [payslipId, workerId]
    );
    if (!payslip) return response.status(404).json({ message: 'Slip gaji tidak ditemukan' });

    return sendPayslipPdf(response, { storedName: payslip.file_path, payslipMonth: payslip.payslip_month, disposition: 'attachment' });
  } catch (error) {
    console.error('[mobile-payslip] downloadMyPayslip', error);
    return response.status(500).json({ message: 'Gagal mengunduh slip gaji' });
  }
};
