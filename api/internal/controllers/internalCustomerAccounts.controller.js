import cleanoxPool from '../../shared/db/cleanox.js';
import { sha256Hex } from '../../shared/middleware/serviceAuth.middleware.js';
import { parseCustomerAccountInput } from '../../shared/utils/customerAccount.js';
import { sendWhatsAppMessage } from '../../shared/utils/whatsappGateway.js';

const parseJson = (buffer) => {
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch {
    return null;
  }
};

// tanda tangan hanya mencakup hash isi, jadi isi harus dicocokkan di sini
const isSignedBody = (req) => Buffer.isBuffer(req.body) && sha256Hex(req.body) === req.serviceContentSha256;
const isPositiveInteger = (value) => Number.isInteger(value) && value > 0;

export const createCustomerAccount = async (req, res) => {
  if (!isSignedBody(req)) return res.status(401).json({ message: 'Akses ditolak' });

  const { account, error } = parseCustomerAccountInput(parseJson(req.body));
  if (error) return res.status(400).json({ message: error });

  try {
    // nama kolom hanya berasal dari parseCustomerAccountInput
    const [result] = await cleanoxPool.query('INSERT INTO mst_customer_accounts SET ?', [account]);
    const { name, phone, address } = account;
    return res.status(201).json({ data: { id: result.insertId, name, phone, address } });
  } catch (insertError) {
    if (insertError.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ message: 'Username atau email sudah dipakai. Bila sudah punya akun, masuk dengan password.' });
    }
    console.error('[internalCustomerAccounts/create]', insertError.code || insertError.message);
    return res.status(500).json({ message: 'Gagal menyimpan akun' });
  }
};

export const sendPhoneOtp = async (req, res) => {
  if (!isSignedBody(req)) return res.status(401).json({ message: 'Akses ditolak' });

  const { phone, code } = parseJson(req.body) || {};
  if (!/^0\d{8,14}$/.test(phone) || !/^\d{6}$/.test(code)) return res.status(400).json({ message: 'Data tidak sah' });

  // teks ditetapkan di sini supaya route ini tidak bisa dipakai mengirim pesan bebas
  const isSent = await sendWhatsAppMessage(phone, `Kode verifikasi Cleanox Anda: ${code}. Berlaku 5 menit. Jangan berikan kode ini kepada siapa pun.`);
  return isSent ? res.json({ data: { sent: true } }) : res.status(502).json({ message: 'WhatsApp gagal dikirim' });
};

export const verifyCustomerPhone = async (req, res) => {
  if (!isSignedBody(req)) return res.status(401).json({ message: 'Akses ditolak' });

  const { account_id: accountId, phone } = parseJson(req.body) || {};
  if (!isPositiveInteger(accountId) || typeof phone !== 'string') return res.status(400).json({ message: 'Data tidak sah' });

  try {
    const [result] = await cleanoxPool.query(
      'UPDATE mst_customer_accounts SET phone_verified_at = NOW() WHERE id = ? AND phone = ?',
      [accountId, phone]
    );
    return result.affectedRows === 1
      ? res.json({ data: { id: accountId } })
      : res.status(409).json({ message: 'Nomor akun berubah. Minta kode baru.' });
  } catch (updateError) {
    console.error('[internalCustomerAccounts/verify-phone]', updateError.code || updateError.message);
    return res.status(500).json({ message: 'Gagal menyimpan verifikasi' });
  }
};
