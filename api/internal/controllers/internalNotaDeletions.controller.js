import cleanoxPool from '../../shared/db/cleanox.js';
import { sha256Hex } from '../../shared/middleware/serviceAuth.middleware.js';
import { PosPaymentError } from '../../shared/utils/posPayments.js';
import { decideTransactionDeletion } from '../../shared/utils/posTransactionDeletion.js';

const DECISIONS = ['approve', 'reject'];

const parseJson = (buffer) => {
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch {
    return null;
  }
};

export const decideNotaDeletion = async (req, res) => {
  // tanda tangan hanya mencakup hash isi, jadi isi harus dicocokkan di sini
  if (!Buffer.isBuffer(req.body) || sha256Hex(req.body) !== req.serviceContentSha256) {
    return res.status(401).json({ message: 'Akses ditolak' });
  }
  const body = parseJson(req.body);
  if (!DECISIONS.includes(body?.decision)) {
    return res.status(400).json({ message: 'Keputusan tidak valid' });
  }

  const connection = await cleanoxPool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await decideTransactionDeletion(connection, {
      deletionId: Number(req.params.id) || 0,
      approve: body.decision === 'approve',
      deciderName: body.decided_by_name,
      note: body.note,
    });
    await connection.commit();
    return res.json(result);
  } catch (error) {
    await connection.rollback();
    if (error instanceof PosPaymentError) {
      return res.status(error.status).json({ message: error.message });
    }
    console.error('[internalNotaDeletions/decide]', error.message);
    return res.status(500).json({ message: 'Gagal memproses keputusan hapus nota' });
  } finally {
    connection.release();
  }
};
