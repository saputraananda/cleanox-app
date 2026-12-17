import cleanoxPool from '../../shared/db/cleanox.js';
import { createPosTracking } from '../../shared/utils/posTracking.js';

/**
 * Lets an admin run a mobile worker handler for one home service assignment.
 * Sets req.actingAdmin, swaps req.user.id to the worker, and records who did it.
 */
export const actAsWorker = (actionLabel) => async (req, res, next) => {
  const transactionId = Number(req.params.id);
  const assignmentId = Number(req.params.assignmentId);

  try {
    const [[assignment]] = await cleanoxPool.query(
      `SELECT a.employee_id, a.employee_name, t.status, t.service_mode, t.is_history_entry
       FROM tr_worker_assignments a
       INNER JOIN tr_transactions t ON t.id = a.transaction_id
       WHERE a.id = ? AND a.transaction_id = ?`,
      [assignmentId || 0, transactionId || 0]
    );
    if (!assignment) {
      return res.status(404).json({ message: 'Tugas worker tidak ditemukan di nota ini' });
    }
    if (
      String(assignment.service_mode) === 'take_home'
      || Number(assignment.is_history_entry)
      || assignment.status === 'Cancelled'
    ) {
      return res.status(400).json({ message: 'Nota ini tidak bisa diisi atas nama worker' });
    }

    const admin = { id: req.user.id, name: req.user.name || req.user.username || `#${req.user.id}` };
    req.actingAdmin = admin;
    req.user = { ...req.user, id: assignment.employee_id };

    res.on('finish', () => {
      if (res.statusCode >= 400) return;
      createPosTracking(
        cleanoxPool,
        transactionId,
        assignment.status,
        'Diisi admin',
        `${admin.name} ${actionLabel} atas nama ${assignment.employee_name}`,
        admin.id
      ).catch((error) => console.error('[pos/actAsWorker] log', error.message));
    });

    return next();
  } catch (error) {
    console.error('[pos/actAsWorker]', error.message);
    return res.status(500).json({ message: 'Gagal memeriksa tugas worker' });
  }
};
