import { Router } from 'express';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import {
  createPosTransaction,
  getPosServices,
  getPosSummary,
  getPosTransactionDetail,
  getPosTransactionMyWaschenBalance,
  getPosTransactions,
  getPosCalendar,
  getPosWorkers,
  sendPosCustomerNotification,
  sendPosGroupNotification,
  servePosTaskEvidenceFile,
  servePosCustomerPhoto,
  servePosPaymentProof,
  servePosScheduleProof,
  servePosTakehomeEvidenceFile,
  customerPhotoUploadMiddleware,
  paymentProofUploadMiddleware,
  takehomeEvidenceUploadMiddleware,
  scheduleProofUploadMiddleware,
  MAX_SCHEDULE_PROOF_FILES,
  uploadPosCustomerPhoto,
  deletePosCustomerPhoto,
  uploadPosPaymentProof,
  deletePosPaymentProof,
  addPosTransactionPayment,
  getPosPaymentSettings,
  voidPosTransactionPayment,
  updatePosTransactionHeaderOffers,
  updatePosTransactionTransportFee,
  updatePosTransactionWaktuJalan,
  updatePosAssignments,
  updatePosTransactionStatus,
  updatePosTransactionBillingHours,
  updatePosTransactionItemMeter,
  updatePosTransactionItem,
  deletePosTransactionItem,
  addPosTransactionItem,
  reschedulePosTransaction,
  cancelPosTransaction,
  updatePosTakehomeStage,
  clearPosTakehomeStage,
  uploadPosTakehomeStageEvidence,
} from '../controllers/posTransactions.controller.js';
import { getCareReportTips } from '../controllers/posMaster.controller.js';
import { authorizePosAccess } from './posAuthorize.js';
import { actAsWorker } from '../middleware/actAsWorker.middleware.js';
import {
  acceptTask,
  completeTask,
  deleteAdminEvidencePhoto,
  deleteAssignmentPhoto,
  handleEvidenceUpload,
  startTask,
  submitSurveyExternal,
  updateAdminAssignmentStatus,
  uploadAdminEvidencePhoto,
  uploadAfterPhoto,
  uploadBeforePhoto,
  upsertItemWorkNote,
} from '../../mobile/controllers/mobileTasks.controller.js';

import { requestPosTransactionDeletion } from '../controllers/posTransactionDeletion.controller.js';

const router = Router();

const handleCustomerPhotoUpload = (req, res, next) => {
  customerPhotoUploadMiddleware(req, res, (err) => {
    if (err) {
      const message = err.code === 'LIMIT_FILE_SIZE'
        ? 'Ukuran foto referensi melebihi 5 MB'
        : err.message || 'Upload foto referensi gagal';
      return res.status(400).json({ message });
    }
    next();
  });
};

const handlePaymentProofUpload = (req, res, next) => {
  paymentProofUploadMiddleware(req, res, (err) => {
    if (err) {
      const message = err.code === 'LIMIT_FILE_SIZE'
        ? 'Ukuran bukti pembayaran melebihi 5 MB'
        : err.message || 'Upload bukti pembayaran gagal';
      return res.status(400).json({ message });
    }
    next();
  });
};

const handleTakehomeEvidenceUpload = (req, res, next) => {
  takehomeEvidenceUploadMiddleware(req, res, (err) => {
    if (err) {
      const message = err.code === 'LIMIT_FILE_SIZE'
        ? 'Ukuran foto evidence melebihi 5 MB'
        : err.message || 'Upload evidence take-home gagal';
      return res.status(400).json({ message });
    }
    next();
  });
};

const handleScheduleProofUpload = (req, res, next) => {
  scheduleProofUploadMiddleware(req, res, (err) => {
    if (err) {
      let message = err.message || 'Upload foto bukti gagal';
      if (err.code === 'LIMIT_FILE_SIZE') message = 'Ukuran foto bukti melebihi 5 MB';
      else if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
        message = `Maksimal ${MAX_SCHEDULE_PROOF_FILES} foto bukti`;
      }
      return res.status(400).json({ message });
    }
    next();
  });
};

router.use(authenticate);
router.use(authorizePosAccess);

router.get('/summary', getPosSummary);
router.get('/services', getPosServices);
router.get('/workers', getPosWorkers);
router.get('/calendar', getPosCalendar);
router.get('/task-evidence/:filename', servePosTaskEvidenceFile);
router.get('/customer-photo/:filename', servePosCustomerPhoto);
router.get('/payment-proof/:filename', servePosPaymentProof);
router.get('/schedule-proof/:filename', servePosScheduleProof);
router.get('/takehome-evidence/:filename', servePosTakehomeEvidenceFile);
router.get('/care-report/tips', getCareReportTips);
router.get('/payment-settings', getPosPaymentSettings);
router.get('/', getPosTransactions);
router.get('/:id', getPosTransactionDetail);

router.post('/', createPosTransaction);
router.patch('/:id/status', updatePosTransactionStatus);
router.get('/:id/mywaschen-balance', getPosTransactionMyWaschenBalance);
router.post('/:id/payments', addPosTransactionPayment);
router.post('/:id/payments/:paymentId/void', voidPosTransactionPayment);
router.patch('/:id/header-offers', updatePosTransactionHeaderOffers);
router.patch('/:id/transport-fee', updatePosTransactionTransportFee);
router.patch('/:id/waktu-jalan', updatePosTransactionWaktuJalan);
router.patch('/:id/billing-hours', updatePosTransactionBillingHours);
router.patch('/:id/items/:itemId/meter', updatePosTransactionItemMeter);
router.patch('/:id/items/:itemId', updatePosTransactionItem);
router.delete('/:id/items/:itemId', deletePosTransactionItem);
router.post('/:id/items', addPosTransactionItem);
router.patch('/:id/reschedule', handleScheduleProofUpload, reschedulePosTransaction);
router.patch('/:id/cancel', handleScheduleProofUpload, cancelPosTransaction);
router.post('/:id/delete-request', requestPosTransactionDeletion);
router.patch('/:id/assignments', updatePosAssignments);

// Backup for a daily worker who cannot update: the admin runs the mobile handlers for them.
const assist = '/:id/assignments/:assignmentId/assist';
router.post(`${assist}/accept`, actAsWorker('menerima tugas'), acceptTask);
router.post(`${assist}/start`, handleEvidenceUpload, actAsWorker('memulai pengerjaan'), startTask);
router.post(`${assist}/before-photo`, handleEvidenceUpload, actAsWorker('mengunggah foto before'), uploadBeforePhoto);
router.post(`${assist}/after-photo`, handleEvidenceUpload, actAsWorker('mengunggah foto after'), uploadAfterPhoto);
router.delete(`${assist}/photos/:photoId`, actAsWorker('menghapus foto'), deleteAssignmentPhoto);
router.put(`${assist}/items/:itemId/work-note`, actAsWorker('mengisi catatan layanan'), upsertItemWorkNote);
router.post(`${assist}/survey-external`, actAsWorker('menandai survey eksternal'), submitSurveyExternal);
router.post(`${assist}/complete`, actAsWorker('menyelesaikan tugas'), completeTask);
router.post('/:id/items/:itemId/evidence/:kind', handleEvidenceUpload, uploadAdminEvidencePhoto);
router.delete('/:id/evidence/photos/:photoId', deleteAdminEvidencePhoto);
router.patch('/:id/assignments/:assignmentId/status', updateAdminAssignmentStatus);
router.patch('/:id/takehome-stages/:stage', updatePosTakehomeStage);
router.post('/:id/takehome-stages/:stage/clear', clearPosTakehomeStage);
router.post(
  '/:id/takehome-stages/:stage/evidence',
  handleTakehomeEvidenceUpload,
  uploadPosTakehomeStageEvidence
);
router.post('/:id/customer-photos', handleCustomerPhotoUpload, uploadPosCustomerPhoto);
router.delete('/:id/customer-photos/:photoId', deletePosCustomerPhoto);
router.post('/:id/payment-proofs', handlePaymentProofUpload, uploadPosPaymentProof);
router.delete('/:id/payment-proofs/:photoId', deletePosPaymentProof);
router.post('/:id/notify-group', sendPosGroupNotification);
router.post('/:id/notify-customer', sendPosCustomerNotification);

export default router;
