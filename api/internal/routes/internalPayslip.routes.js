import { Router } from 'express';
import { requireServiceSignature } from '../../shared/middleware/serviceAuth.middleware.js';
import {
  deleteEmployeePayslip,
  listEmployeePayslips,
  listPayslipSummary,
  payslipUploadMiddleware,
  uploadEmployeePayslip,
  viewEmployeePayslip,
} from '../controllers/internalPayslip.controller.js';

// Hanya untuk backend-superapp. Tanda tangan diperiksa sebelum isi berkas dibaca.
const router = Router();

router.use(requireServiceSignature);

router.get('/summary', listPayslipSummary);
router.get('/:employeeId', listEmployeePayslips);
router.post('/:employeeId/:month', payslipUploadMiddleware, uploadEmployeePayslip);
router.get('/:employeeId/:payslipId/file', viewEmployeePayslip);
router.delete('/:employeeId/:payslipId', deleteEmployeePayslip);

export default router;
