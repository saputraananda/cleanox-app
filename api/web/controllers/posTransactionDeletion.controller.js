import cleanoxPool from '../../shared/db/cleanox.js';
import { PosPaymentError } from '../../shared/utils/posPayments.js';
import { requestTransactionDeletion } from '../../shared/utils/posTransactionDeletion.js';

export const requestPosTransactionDeletion = async (req, res) => {
  const transactionId = Number(req.params.id);
  if (!transactionId) {
    return res.status(400).json({ message: 'ID transaksi tidak valid' });
  }

  const connection = await cleanoxPool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await requestTransactionDeletion(connection, {
      transactionId,
      reason: req.body?.reason,
      actor: { id: req.user.id, name: req.user.name || req.user.username || `#${req.user.id}` },
    });
    await connection.commit();
    return res.json({
      ...result,
      message: result.needsApproval ? 'Pengajuan hapus dikirim, menunggu approval' : 'Nota dihapus',
    });
  } catch (error) {
    await connection.rollback();
    if (error instanceof PosPaymentError) {
      return res.status(error.status).json({ message: error.message });
    }
    console.error('[pos/requestPosTransactionDeletion]', error.message);
    return res.status(500).json({ message: 'Gagal menghapus nota' });
  } finally {
    connection.release();
  }
};
