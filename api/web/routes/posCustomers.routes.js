import { Router } from 'express';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import {
  createPosCustomer,
  createPosCustomerAddress,
  deletePosCustomerAddress,
  ensureLegacyCustomer,
  getPosCustomerAddresses,
  getPosCustomerDetail,
  getPosCustomerMyWaschenLink,
  getPosCustomerTransactions,
  getPosCustomers,
  getWaschenEmployees,
  getWaschenReferralBranches,
  linkPosCustomerToMyWaschen,
  patchPosCustomerAddress,
  searchMyWaschenCustomersHandler,
  unlinkPosCustomerFromMyWaschen,
  setPrimaryPosCustomerAddress,
  updatePosCustomer,
  updatePosCustomerAddress,
} from '../controllers/posCustomers.controller.js';

const router = Router();

const authorizePosAccess = (req, res, next) => {
  const role = req.user?.role;
  const isManagement = req.user?.isManagement;
  const companyId = req.user?.company_id;

  if (companyId !== 1 && !isManagement) {
    return res.status(403).json({ message: 'Akses POS hanya untuk company_id = 1' });
  }

  if (['admin', 'management'].includes(role) || isManagement) {
    return next();
  }

  return res.status(403).json({ message: 'Akses ditolak: hanya admin atau management' });
};

router.use(authenticate);
router.use(authorizePosAccess);

router.get('/waschen-referral-branches', getWaschenReferralBranches);
router.get('/waschen-employees', getWaschenEmployees);
router.post('/ensure-legacy', ensureLegacyCustomer);
router.get('/mywaschen/search', searchMyWaschenCustomersHandler);
router.get('/', getPosCustomers);
router.get('/:id', getPosCustomerDetail);
router.get('/:id/transactions', getPosCustomerTransactions);
router.post('/', createPosCustomer);
router.patch('/:id/address', patchPosCustomerAddress);
router.put('/:id', updatePosCustomer);

// Hubungan manual ke customer MyWaschen (saldo)
router.get('/:id/mywaschen', getPosCustomerMyWaschenLink);
router.put('/:id/mywaschen', linkPosCustomerToMyWaschen);
router.delete('/:id/mywaschen', unlinkPosCustomerFromMyWaschen);

// Customer Address Book routes
router.get('/:id/addresses', getPosCustomerAddresses);
router.post('/:id/addresses', createPosCustomerAddress);
router.put('/:id/addresses/:addressId', updatePosCustomerAddress);
router.patch('/:id/addresses/:addressId/primary', setPrimaryPosCustomerAddress);
router.delete('/:id/addresses/:addressId', deletePosCustomerAddress);

export default router;
