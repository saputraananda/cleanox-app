import { Router } from 'express';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import {
  listCategories,
  listSatuans,
  listServices,
  createService,
  updateService,
  deleteService,
  listPromos,
  getPromoDetail,
  createPromo,
  updatePromo,
  listDiscounts,
  getDiscountDetail,
  createDiscount,
  updateDiscount,
  listPaymentMethods,
  listComplaints,
  getCareReportTips,
  createCareReportTip,
  updateCareReportTip,
  deleteCareReportTip,
} from '../controllers/posMaster.controller.js';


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

router.get('/categories', listCategories);
router.get('/satuans', listSatuans);
router.get('/services', listServices);
router.post('/services', createService);
router.put('/services/:id', updateService);
router.delete('/services/:id', deleteService);

router.get('/payment-methods', listPaymentMethods);
router.get('/complaints', listComplaints);

router.get('/promos', listPromos);
router.get('/promos/:id', getPromoDetail);
router.post('/promos', createPromo);
router.put('/promos/:id', updatePromo);

router.get('/discounts', listDiscounts);
router.get('/discounts/:id', getDiscountDetail);
router.post('/discounts', createDiscount);
router.put('/discounts/:id', updateDiscount);

router.get('/care-report-tips', getCareReportTips);
router.post('/care-report-tips', createCareReportTip);
router.put('/care-report-tips/:id', updateCareReportTip);
router.delete('/care-report-tips/:id', deleteCareReportTip);

export default router;


