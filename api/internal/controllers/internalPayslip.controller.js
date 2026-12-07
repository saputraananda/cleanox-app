import crypto from 'crypto';
import path from 'path';
import multer from 'multer';
import cleanoxPool from '../../shared/db/cleanox.js';
import { sha256Hex } from '../../shared/middleware/serviceAuth.middleware.js';
import { findActiveCleanoxEmployee } from '../../shared/utils/cleanoxEmployee.js';
import {
  deletePayslipFile,
  isPdfBuffer,
  sanitizeDisplayFileName,
  savePayslipBuffer,
  sendPayslipPdf,
} from '../../shared/utils/payslipStorage.js';

const MAX_PAYSLIP_BYTES = 10 * 1024 * 1024;
const PAYSLIP_MONTH_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;
const MIN_PAYSLIP_YEAR = 2000;
const MAX_PAYSLIP_YEAR = 2100;
const DUPLICATE_ENTRY_ERROR_CODE = 'ER_DUP_ENTRY';
const INVALID_PARAMETER_MESSAGE = 'Parameter tidak valid';

const payslipUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PAYSLIP_BYTES },
  fileFilter: (_request, file, callback) => {
    const isPdfFile = path.extname(file.originalname).toLowerCase() === '.pdf' && file.mimetype === 'application/pdf';
    return isPdfFile ? callback(null, true) : callback(new Error('Slip gaji harus berupa file PDF.'));
  },
});

export const payslipUploadMiddleware = (request, response, next) =>
  payslipUpload.single('file')(request, response, (error) => {
    if (!error) return next();
    const message = error.code === 'LIMIT_FILE_SIZE' ? 'Ukuran file melebihi 10 MB' : error.message;
    return response.status(400).json({ message });
  });

const toPositiveInteger = (value) => {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
};

function isValidPayslipMonth(month) {
  const match = PAYSLIP_MONTH_PATTERN.exec(String(month || ''));
  return Boolean(match) && Number(match[1]) >= MIN_PAYSLIP_YEAR && Number(match[1]) <= MAX_PAYSLIP_YEAR;
}

const sendServerError = (response, error, label) => {
  console.error(`[internal-payslip] ${label}`, error);
  return response.status(500).json({ message: 'Terjadi kesalahan pada layanan slip gaji' });
};

const contentHashMatches = (fileBuffer, signedContentSha256) =>
  crypto.timingSafeEqual(Buffer.from(sha256Hex(fileBuffer), 'hex'), Buffer.from(signedContentSha256, 'hex'));

export const listPayslipSummary = async (_request, response) => {
  try {
    const [rows] = await cleanoxPool.query(
      `SELECT employee_id, COUNT(*) AS payslip_count, MAX(payslip_month) AS latest_payslip_month
         FROM tr_payslip_cleanox
        GROUP BY employee_id`
    );
    return response.json({ items: rows });
  } catch (error) {
    return sendServerError(response, error, 'listPayslipSummary');
  }
};

export const listEmployeePayslips = async (request, response) => {
  try {
    const employeeId = toPositiveInteger(request.params.employeeId);
    if (!employeeId) return response.status(400).json({ message: INVALID_PARAMETER_MESSAGE });

    const [rows] = await cleanoxPool.query(
      `SELECT id, employee_id, payslip_month, file_name, uploaded_by, created_at, updated_at
         FROM tr_payslip_cleanox
        WHERE employee_id = ?
        ORDER BY payslip_month DESC`,
      [employeeId]
    );
    return response.json({ items: rows });
  } catch (error) {
    return sendServerError(response, error, 'listEmployeePayslips');
  }
};

export const uploadEmployeePayslip = async (request, response) => {
  let newStoredName = null;
  try {
    const employeeId = toPositiveInteger(request.params.employeeId);
    const payslipMonth = request.params.month;
    if (!employeeId || !isValidPayslipMonth(payslipMonth)) {
      return response.status(400).json({ message: INVALID_PARAMETER_MESSAGE });
    }
    if (!request.file) return response.status(400).json({ message: 'File PDF wajib diupload' });
    if (!isPdfBuffer(request.file.buffer)) return response.status(400).json({ message: 'Berkas bukan PDF yang valid' });
    if (!contentHashMatches(request.file.buffer, request.serviceContentSha256)) {
      return response.status(400).json({ message: 'Isi berkas tidak sesuai tanda tangan' });
    }
    if (!(await findActiveCleanoxEmployee(employeeId))) {
      return response.status(404).json({ message: 'Karyawan aktif tidak ditemukan' });
    }

    const uploadedBy = toPositiveInteger(request.headers['x-actor-employee-id']);
    const displayFileName = sanitizeDisplayFileName(request.file.originalname);
    const [[existingPayslip]] = await cleanoxPool.query(
      'SELECT id, file_path FROM tr_payslip_cleanox WHERE employee_id = ? AND payslip_month = ? LIMIT 1',
      [employeeId, payslipMonth]
    );

    newStoredName = savePayslipBuffer(request.file.buffer);
    if (existingPayslip) {
      await cleanoxPool.query(
        'UPDATE tr_payslip_cleanox SET file_path = ?, file_name = ?, uploaded_by = ? WHERE id = ?',
        [newStoredName, displayFileName, uploadedBy, existingPayslip.id]
      );
      deletePayslipFile(existingPayslip.file_path);
    } else {
      await cleanoxPool.query(
        'INSERT INTO tr_payslip_cleanox (employee_id, payslip_month, file_path, file_name, uploaded_by) VALUES (?, ?, ?, ?, ?)',
        [employeeId, payslipMonth, newStoredName, displayFileName, uploadedBy]
      );
    }

    return response.json({
      message: existingPayslip ? 'Slip gaji diperbarui' : 'Slip gaji berhasil diupload',
      payslip_month: payslipMonth,
      replaced: Boolean(existingPayslip),
    });
  } catch (error) {
    if (newStoredName) deletePayslipFile(newStoredName);
    if (error.code === DUPLICATE_ENTRY_ERROR_CODE) {
      return response.status(409).json({ message: 'Slip bulan ini sedang diproses, coba lagi' });
    }
    return sendServerError(response, error, 'uploadEmployeePayslip');
  }
};

export const viewEmployeePayslip = async (request, response) => {
  try {
    const employeeId = toPositiveInteger(request.params.employeeId);
    const payslipId = toPositiveInteger(request.params.payslipId);
    if (!employeeId || !payslipId) return response.status(400).json({ message: INVALID_PARAMETER_MESSAGE });

    const [[payslip]] = await cleanoxPool.query(
      'SELECT payslip_month, file_path FROM tr_payslip_cleanox WHERE id = ? AND employee_id = ? LIMIT 1',
      [payslipId, employeeId]
    );
    if (!payslip) return response.status(404).json({ message: 'Slip gaji tidak ditemukan' });

    return sendPayslipPdf(response, { storedName: payslip.file_path, payslipMonth: payslip.payslip_month, disposition: 'inline' });
  } catch (error) {
    return sendServerError(response, error, 'viewEmployeePayslip');
  }
};

export const deleteEmployeePayslip = async (request, response) => {
  try {
    const employeeId = toPositiveInteger(request.params.employeeId);
    const payslipId = toPositiveInteger(request.params.payslipId);
    if (!employeeId || !payslipId) return response.status(400).json({ message: INVALID_PARAMETER_MESSAGE });

    const [[payslip]] = await cleanoxPool.query(
      'SELECT id, file_path FROM tr_payslip_cleanox WHERE id = ? AND employee_id = ? LIMIT 1',
      [payslipId, employeeId]
    );
    if (payslip) {
      await cleanoxPool.query('DELETE FROM tr_payslip_cleanox WHERE id = ?', [payslip.id]);
      deletePayslipFile(payslip.file_path);
    }
    return response.json({ deleted: true });
  } catch (error) {
    return sendServerError(response, error, 'deleteEmployeePayslip');
  }
};
