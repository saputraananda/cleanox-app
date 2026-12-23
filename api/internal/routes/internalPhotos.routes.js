import { Router } from 'express';
import { requirePhotoServiceSignature } from '../../shared/middleware/serviceAuth.middleware.js';
import { serveMobileTakehomeEvidenceFile } from '../../mobile/controllers/mobileTasks.controller.js';
import { servePosTaskEvidenceFile } from '../../web/controllers/posTransactions.controller.js';

// Hanya untuk cleanox-customer. Tanda tangan layanan diperiksa sebelum berkas dibaca.
const router = Router();

router.use(requirePhotoServiceSignature);

router.get('/takehome/:filename', serveMobileTakehomeEvidenceFile);
router.get('/task-evidence/:filename', servePosTaskEvidenceFile);

export default router;
