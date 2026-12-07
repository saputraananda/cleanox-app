import { Router } from 'express';
import { authenticate, requireMobileWorker } from '../../shared/middleware/auth.middleware.js';
import { downloadMyPayslip, listMyPayslips } from '../controllers/mobilePayslip.controller.js';

const router = Router();

router.use(authenticate, requireMobileWorker);

router.get('/', listMyPayslips);
router.get('/:id/download', downloadMyPayslip);

export default router;
