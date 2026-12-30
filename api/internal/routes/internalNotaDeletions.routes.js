import express from 'express';
import { decideNotaDeletion } from '../controllers/internalNotaDeletions.controller.js';
import { requireServiceSignature } from '../../shared/middleware/serviceAuth.middleware.js';

// Hanya untuk backend-superapp. Hak menyetujui diperiksa di sana.
const router = express.Router();

router.post(
  '/:id/decision',
  requireServiceSignature,
  express.raw({ type: 'application/json', limit: '10kb' }),
  decideNotaDeletion
);

export default router;
