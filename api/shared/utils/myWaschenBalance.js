import { myWaschenPool } from '../db/cleanox.js';

// Kategori selain Member; saldo Member = total saldo dikurangi jumlah kategori ini
// (rumus yang sama dengan getWalletBalances di backend-superapp/controllers/MyWaschen/utils/wallet.js).
const NON_MEMBER_WALLETS = ['Deposit', 'Kompensasi', 'Partnership', 'KOL'];

const SEARCH_MIN_LENGTH = 2;
const SEARCH_LIMIT = 20;

export function maskPhoneNumber(phone) {
  const text = String(phone || '').trim();
  if (!text) return null;
  if (text.length <= 6) return 'xxxx';
  return `${text.slice(0, 4)}xxxx${text.slice(-2)}`;
}

/** @param {{ wallet: string, balance: number|string }[]} nonMemberRows */
export function computeMemberBalance(totalBalance, nonMemberRows) {
  const total = Math.max(0, Number(totalBalance) || 0);
  const others = nonMemberRows
    .filter((row) => NON_MEMBER_WALLETS.includes(row.wallet))
    .reduce((sum, row) => sum + Math.max(0, Math.round(Number(row.balance) || 0)), 0);
  return Math.max(0, Math.round(total - others));
}

export async function getMyWaschenCustomer(customerId) {
  const [rows] = await myWaschenPool.query(
    `SELECT id, name, phone, deposit_balance FROM mst_customer WHERE id = ? LIMIT 1`,
    [customerId]
  );
  return rows[0] || null;
}

async function queryNonMemberRows(connection, customerIds) {
  try {
    const [rows] = await connection.query(
      `SELECT customer_id, wallet,
              COALESCE(SUM(CASE WHEN type = 'Payment_Debit' THEN -amount ELSE amount END), 0) AS balance
       FROM tr_customer_deposit
       WHERE customer_id IN (?) AND wallet <> 'Member'
       GROUP BY customer_id, wallet`,
      [customerIds]
    );
    return rows;
  } catch (error) {
    // Kolom wallet belum dimigrasi di MyWaschen: seluruh saldo dianggap Member.
    if (error?.code !== 'ER_BAD_FIELD_ERROR') throw error;
    return [];
  }
}

export async function getMemberWalletBalance(customer, connection = myWaschenPool) {
  const nonMemberRows = await queryNonMemberRows(connection, [customer.id]);
  return computeMemberBalance(customer.deposit_balance, nonMemberRows);
}

/** @returns {Promise<Map<number, number>>} saldo Member per id customer MyWaschen */
export async function getMemberBalances(customerIds) {
  const balances = new Map();
  if (!customerIds.length) return balances;
  const [customers] = await myWaschenPool.query(
    `SELECT id, deposit_balance FROM mst_customer WHERE id IN (?)`,
    [customerIds]
  );
  const nonMemberRows = await queryNonMemberRows(myWaschenPool, customerIds);
  customers.forEach((customer) => {
    const ownRows = nonMemberRows.filter((row) => Number(row.customer_id) === Number(customer.id));
    balances.set(Number(customer.id), computeMemberBalance(customer.deposit_balance, ownRows));
  });
  return balances;
}

/** Pencarian bebas lewat nama saja; nomor hanya ditampilkan tersamar untuk membedakan nama kembar. */
export async function searchMyWaschenCustomers(keyword) {
  const term = String(keyword || '').trim();
  if (term.length < SEARCH_MIN_LENGTH) return [];
  const [rows] = await myWaschenPool.query(
    `SELECT id, name, phone FROM mst_customer WHERE name LIKE ? ORDER BY name ASC LIMIT ?`,
    [`%${term}%`, SEARCH_LIMIT]
  );
  return rows.map((row) => ({
    id: Number(row.id),
    name: row.name,
    phone_masked: maskPhoneNumber(row.phone),
  }));
}

async function inMyWaschenTransaction(work) {
  const connection = await myWaschenPool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

/** Mengunci baris customer supaya potongan bersamaan antre, bukan saling menimpa. */
async function lockCustomer(connection, customerId) {
  const [[customer]] = await connection.query(
    `SELECT id, deposit_balance FROM mst_customer WHERE id = ? LIMIT 1 FOR UPDATE`,
    [customerId]
  );
  return customer || null;
}

async function writeMutation(connection, { customerId, type, amount, balanceBefore, balanceAfter, notes }) {
  await connection.query(`UPDATE mst_customer SET deposit_balance = ?, updated_at = NOW() WHERE id = ?`, [
    balanceAfter,
    customerId,
  ]);
  const [result] = await connection.query(
    `INSERT INTO tr_customer_deposit
      (customer_id, type, wallet, amount, balance_before, balance_after, payment_method, notes)
     VALUES (?, ?, 'Member', ?, ?, ?, 'Potong Saldo Member', ?)`,
    [customerId, type, amount, balanceBefore, balanceAfter, notes]
  );
  return result.insertId;
}

/** @returns {Promise<{ debitId: number|null, available: number }>} debitId null bila saldo Member kurang */
export async function debitMemberBalance({ customerId, amount, transactionNo, actorId }) {
  return inMyWaschenTransaction(async (connection) => {
    const customer = await lockCustomer(connection, customerId);
    const available = customer ? await getMemberWalletBalance(customer, connection) : 0;
    if (!customer || available < amount) return { debitId: null, available };
    const balanceBefore = Number(customer.deposit_balance);
    const debitId = await writeMutation(connection, {
      customerId,
      type: 'Payment_Debit',
      amount,
      balanceBefore,
      balanceAfter: balanceBefore - amount,
      notes: `Pembayaran nota Cleanox ${transactionNo} (karyawan ${actorId ?? '-'})`,
    });
    return { debitId, available };
  });
}

/** Mengembalikan satu potongan; aman dipanggil ulang untuk debitId yang sama. */
export async function refundMemberBalance({ customerId, amount, debitId, transactionNo }) {
  const marker = `[debit #${debitId}]`;
  return inMyWaschenTransaction(async (connection) => {
    const customer = await lockCustomer(connection, customerId);
    if (!customer) throw new Error(`Customer MyWaschen ${customerId} tidak ditemukan`);
    const [refunds] = await connection.query(
      `SELECT id FROM tr_customer_deposit WHERE customer_id = ? AND type = 'Refund' AND notes LIKE ? LIMIT 1`,
      [customerId, `%${marker}%`]
    );
    if (refunds.length) return;
    const balanceBefore = Number(customer.deposit_balance);
    await writeMutation(connection, {
      customerId,
      type: 'Refund',
      amount,
      balanceBefore,
      balanceAfter: balanceBefore + Number(amount),
      notes: `Pembatalan pembayaran nota Cleanox ${transactionNo} ${marker}`,
    });
  });
}
