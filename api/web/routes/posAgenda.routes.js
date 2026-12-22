import { Router } from 'express';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import {
  activityPhotoUploadMiddleware,
  cancelAgenda,
  createAgenda,
  deleteAgendaActivityPhoto,
  getAgendaDetail,
  getAgendaSummary,
  getAgendaWorkers,
  listAgendas,
  scheduleAgenda,
  serveAgendaActivityPhoto,
  updateAgendaWorkers,
  uploadAgendaActivityPhotos,
} from '../controllers/posAgenda.controller.js';
import { authorizePosAccess } from './posAuthorize.js';

const router = Router();

const handleActivityUpload = (req, res, next) => {
  activityPhotoUploadMiddleware(req, res, (err) => {
    if (err) {
      const message =
        err.code === 'LIMIT_FILE_SIZE'
          ? 'Ukuran foto kegiatan melebihi 5 MB'
          : err.message || 'Upload foto kegiatan gagal';
      return res.status(400).json({ message });
    }
    next();
  });
};

router.get('/activity-photo/:filename', authenticate, authorizePosAccess, serveAgendaActivityPhoto);

router.use(authenticate);
router.use(authorizePosAccess);

router.get('/workers', getAgendaWorkers);
router.get('/summary', getAgendaSummary);
router.get('/', listAgendas);
router.post('/', createAgenda);
router.get('/:id', getAgendaDetail);
router.post('/:id/schedule', scheduleAgenda);
router.post('/:id/cancel', cancelAgenda);
router.patch('/:id/workers', updateAgendaWorkers);
router.post('/:id/activity-photos', handleActivityUpload, uploadAgendaActivityPhotos);
router.delete('/:id/activity-photos/:photoId', deleteAgendaActivityPhoto);

export default router;
