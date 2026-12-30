import express from 'express';
import { createCustomerAccount, sendPhoneOtp, verifyCustomerPhone } from '../controllers/internalCustomerAccounts.controller.js';
import { requireAccountServiceSignature } from '../../shared/middleware/serviceAuth.middleware.js';

const router = express.Router();

const readRawJson = express.raw({ type: 'application/json', limit: '10kb' });

router.post('/', requireAccountServiceSignature, readRawJson, createCustomerAccount);
router.post('/otp', requireAccountServiceSignature, readRawJson, sendPhoneOtp);
router.post('/verify-phone', requireAccountServiceSignature, readRawJson, verifyCustomerPhone);

export default router;
