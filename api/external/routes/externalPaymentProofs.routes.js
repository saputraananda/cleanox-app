import { Router } from 'express';
import { requirePaymentProofApiKey } from '../../shared/middleware/apiKey.middleware.js';
import { servePosPaymentProof } from '../../web/controllers/posTransactions.controller.js';
import { listPaymentProofsByNota } from '../controllers/externalPaymentProofs.controller.js';

// Untuk aplikasi lain: hanya membaca bukti pembayaran.
const router = Router();

router.use(requirePaymentProofApiKey);

router.get('/', listPaymentProofsByNota);
router.get('/:filename', servePosPaymentProof);

export default router;
