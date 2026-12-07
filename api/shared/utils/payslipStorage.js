import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const currentDirectory = path.dirname(fileURLToPath(import.meta.url));

const STORAGE_BASE = process.env.UPLOAD_BASE_DIR
  ? path.resolve(process.env.UPLOAD_BASE_DIR)
  : path.resolve(currentDirectory, '../../../src/assets');

// Taruh di luar folder proyek pada produksi: folder ini tidak boleh dilayani sebagai berkas statis.
export const PAYSLIP_DIR = process.env.CLEANOX_PAYSLIP_DIR
  ? path.resolve(process.env.CLEANOX_PAYSLIP_DIR)
  : path.join(STORAGE_BASE, 'worker-payslip');

if (!fs.existsSync(PAYSLIP_DIR)) fs.mkdirSync(PAYSLIP_DIR, { recursive: true });

const STORED_FILE_NAME_PATTERN = /^payslip_cleanox_[\w-]+\.pdf$/;
const PDF_SIGNATURE = '%PDF-';
const DEFAULT_DISPLAY_FILE_NAME = 'slip-gaji.pdf';
const MAX_DISPLAY_FILE_NAME_LENGTH = 255;

export function savePayslipBuffer(buffer) {
  const storedName = `payslip_cleanox_${Date.now()}_${crypto.randomBytes(8).toString('hex')}.pdf`;
  fs.writeFileSync(path.join(PAYSLIP_DIR, storedName), buffer, { flag: 'wx' });
  return storedName;
}

// Mengembalikan path absolut hanya untuk nama berkas buatan sistem ini; selain itu null.
export function resolvePayslipPath(storedName) {
  const baseName = path.basename(String(storedName || ''));
  return STORED_FILE_NAME_PATTERN.test(baseName) ? path.join(PAYSLIP_DIR, baseName) : null;
}

export function deletePayslipFile(storedName) {
  const absolutePath = resolvePayslipPath(storedName);
  if (!absolutePath) return;
  try {
    fs.rmSync(absolutePath, { force: true });
  } catch (error) {
    console.error('[payslip] gagal menghapus berkas:', error.message);
  }
}

// disposition: 'inline' (dilihat HRD) atau 'attachment' (diunduh pekerja). Nama berkas unduhan sengaja ASCII.
export function sendPayslipPdf(res, { storedName, payslipMonth, disposition }) {
  const absolutePath = resolvePayslipPath(storedName);
  if (!absolutePath || !fs.existsSync(absolutePath)) {
    return res.status(404).json({ message: 'File slip gaji tidak ditemukan' });
  }
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `${disposition}; filename="Slip-Gaji-${payslipMonth}.pdf"`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
  });
  return res.sendFile(absolutePath, { cacheControl: false });
}

export const isPdfBuffer = (buffer) =>
  Buffer.isBuffer(buffer) && buffer.subarray(0, PDF_SIGNATURE.length).toString('latin1') === PDF_SIGNATURE;

export function sanitizeDisplayFileName(originalName) {
  const cleaned = String(originalName || '')
    .replace(/[\\/"\x00-\x1f]/g, '')
    .trim()
    .slice(0, MAX_DISPLAY_FILE_NAME_LENGTH);
  return cleaned || DEFAULT_DISPLAY_FILE_NAME;
}
