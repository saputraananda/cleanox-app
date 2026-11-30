import cleanoxPool, { aloraPool, waschenPool } from '../db/cleanox.js';

const ITEM_TABLE = 'tr_cleanox_by_waschen';

/* Nama outlet POS (mst_outlet) disamakan dengan nama lama supaya filter outlet & notifikasi WhatsApp tetap cocok */
const OUTLET_NAME_BY_ID = {
  1: 'Waschen Laundry Raffles Hills',
  2: 'Waschen Citra Grand',
  3: 'Waschen Laundry Legenda Wisata',
  4: 'Waschen Laundry Canadian',
  5: 'Waschen Laundry Kota Wisata',
};
const OUTLET_SQL = `(CASE c.outlet_id ${Object.entries(OUTLET_NAME_BY_ID)
  .map(([id, name]) => `WHEN ${Number(id)} THEN '${name}'`)
  .join(' ')} ELSE c.outlet_name END)`;

const ITEM_FROM_SQL = `${ITEM_TABLE} c
  LEFT JOIN tr_transaction t ON t.id = c.transaction_id
  LEFT JOIN tr_transaction_detail d ON d.id = c.transaction_detail_id`;

/* Status pembayaran lama hanya 'Lunas' / 'Belum Lunas'; tagihan = sisa (grand_total - paid_amount) */
const PAYMENT_FIELDS_SQL = `CASE WHEN t.payment_status = 'Lunas' THEN 'Lunas' ELSE 'Belum Lunas' END AS pembayaran,
  GREATEST(COALESCE(t.grand_total, 0) - COALESCE(t.paid_amount, 0), 0) AS total_tagihan`;

/* Kolom tabel baru di-alias ke nama kolom lama agar bentuk respons API tidak berubah */
const LIST_FIELDS_SQL = `
  c.id,
  ${OUTLET_SQL} AS outlet,
  c.order_no AS no_nota,
  c.customer_name AS customer_nama,
  c.service_name AS nama_item,
  d.condition_notes AS keterangan,
  c.on_hold,
  c.is_continue AS isContinue,
  c.qty AS jumlah,
  c.unit AS satuan_item,
  c.received_at AS tgl_terima,
  t.estimated_finished_at AS tgl_selesai,
  c.status,
  c.pickup_by, c.pickup_at,
  c.cuci_jemur_by, c.cuci_jemur_at,
  c.cuci_jemur_deadline_at,
  c.packing_by, c.packing_at,
  c.pengantaran_by, c.pengantaran_at,
  c.updated_by,
  c.updated_at`;

const TRACKING_FIELDS_SQL = `${LIST_FIELDS_SQL},
  c.customer_phone AS customer_telepon,
  c.customer_address AS alamat_customer,
  c.continue_by,
  c.continue_note AS catatan_cuci_jemur,
  c.cleanox_note AS catatan_by_cleanox,
  ${PAYMENT_FIELDS_SQL},
  c.pickup_photo_file AS pickup_evidance_file,
  c.pickup_photo_path AS pickup_evidance_path,
  c.cuci_jemur_photo_file AS cuci_jemur_file,
  c.cuci_jemur_photo_path AS cuci_jemur_path,
  c.packing_photo_file AS packing_evidance_file,
  c.packing_photo_path AS packing_evidance_path,
  c.pengantaran_photo_file AS pengantaran_file,
  c.pengantaran_photo_path AS pengantaran_path`;

const ITEM_SUMMARY_SQL = `
  c.id,
  c.order_no AS no_nota,
  c.service_name AS nama_item,
  c.on_hold,
  c.is_continue AS isContinue,
  c.continue_by,
  c.continue_note AS catatan_cuci_jemur,
  c.cuci_jemur_deadline_at,
  c.status`;

/* "Tgl selesai" lama = estimasi selesai di POS (tr_transaction.estimated_finished_at) */
const DATE_FIELD_SQL = {
  tgl_terima: 'c.received_at',
  tgl_selesai: 't.estimated_finished_at',
};

/* WhatsApp cabang */
const OUTLET_NUMBER = {
  'Waschen Raffles': '+62 822-1928-1920',
  'Waschen Citra Gran': '+62 821-2779-8574',
  'Wachen Sentrop': '+62 821-2198-5119',
  'Waschen Legenda': '+62 851-2233-2217',
  'Waschen Canadian': '+62 851-8818-8391',
};

/* ── WhatsApp notification Mention ───────────────────────── */
const OUTLET_MENTION = {
  'Waschen Laundry Raffles Hills': ['6289530162883@c.us', '6289501426161@c.us'],
  'Waschen Citra Grand': ['6289616020108@c.us', '6285715225947@c.us'],
  'Waschen Laundry Legenda Wisata': ['62895333561086@c.us'],
  'Waschen Laundry Canadian': ['6283896334423@c.us'],
  'Waschen Laundry Kota Wisata': ['628977300965@c.us', '62895322467407@c.us'],
};

const OUTLET_SHORT = {
  'Waschen Laundry Raffles Hills': 'Raffles',
  'Waschen Citra Grand': 'Citra',
  'Waschen Laundry Legenda Wisata': 'Legenda',
  'Waschen Laundry Canadian': 'Canadian',
  'Waschen Laundry Kota Wisata': 'Kota Wisata',
};

/* WhatsApp link per outlet untuk pembayaran (dari OUTLET_NUMBER) */
const OUTLET_WHATSAPP_LINK = {
  'Waschen Laundry Raffles Hills': 'https://wa.me/6282219281920',
  'Waschen Citra Grand': 'https://wa.me/6282127798574',
  'Waschen Laundry Legenda Wisata': 'https://wa.me/6285122332217',
  'Waschen Laundry Canadian': 'https://wa.me/6285188188391',
  'Waschen Laundry Kota Wisata': 'https://wa.me/628977300965',
};

/* Cutoff waktu: notifikasi hanya untuk pengantaran_at setelah ini */
const NOTIF_START_CUTOFF = '2026-05-12 16:40:00'; // 16:40 WIB, 4 Mei 2026

/* Delay notifikasi setelah pengantaran_at (dalam menit) */
// Development: 1 menit (cepat), Production: 60 menit (1 jam)
const NOTIF_DELAY_MINUTES = process.env.NODE_ENV === 'development' ? 1 : 60;

/**
 * Normalisasi nomor HP atau group JID ke format WhatsApp Gateway.
 * Jika berakhiran @g.us, dipertahankan sebagai group JID.
 * Jika nomor biasa, dikonversi ke format 62xxx.
 */
function formatWaRecipient(to) {
  if (!to) return null;
  const toStr = String(to).trim();
  if (toStr.endsWith('@g.us')) {
    return toStr;
  }
  // Hapus semua karakter selain angka
  let clean = toStr.replace(/\D/g, '');
  if (clean.startsWith('0')) {
    clean = '62' + clean.slice(1);
  }
  if (!clean.startsWith('62')) {
    clean = '62' + clean;
  }
  return clean;
}

async function sendOnHoldWaNotification({ id, no_nota, customer_nama, nama_item, outlet }) {
  const waUrl = (process.env.ALORA_WA_URL || 'http://43.129.37.205:3000').replace(/\/$/, '');
  const waSession = process.env.ALORA_WA_CLEANOX_SESSION || 'cleanox';
  const appUrl = (process.env.APP_URL || process.env.CORS_ORIGIN || '').replace(/\/$/, '');
  const groupId = process.env.NODE_ENV === 'development'
    ? '120363406439867993@g.us'
    : '120363418441595080@g.us';

  if (!waUrl || !waSession) {
    console.warn('[production/onHold] WA gateway env vars not set, skipping WA notification');
    return;
  }

  const mentionIds = OUTLET_MENTION[outlet] || [];
  const mentionText = mentionIds.map((m) => `@${m.replace('@c.us', '')}`).join(' ');
  const outletShort = OUTLET_SHORT[outlet] || outlet || '-';

  const deepLink = appUrl
    ? `${appUrl}/cleanox-by-waschen-production?open_id=${id}&status=Tertunda`
    : null;

  const text =
    `🚨WARNING STATUS TERTUNDA🚨\n\n` +
    `No Nota : ${no_nota || '-'}\n` +
    `Nama Customer : ${customer_nama || '-'}\n` +
    `Nama Item : ${nama_item || '-'}\n` +
    `Cabang : ${outletShort}\n` +
    (deepLink ? `\nLink : ${deepLink}\n` : '') +
    `\nMohon dicek yaa! Terima kasih 🙏` +
    (mentionText ? `\n${mentionText}` : '');

  const body = {
    session: waSession,
    to: formatWaRecipient(groupId),
    message: text,
  };

  const MAX_ATTEMPTS = 3;
  const RETRY_DELAY_MS = 5000; // 5 seconds between retries

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 60000); // 60s

      const resp = await fetch(`${waUrl}/api/send-message`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (resp.ok) {
        console.log(`[production/onHold] WA notification sent to group (attempt ${attempt})`);
        return; // success — stop retrying
      }

      const errText = await resp.text().catch(() => '(no body)');
      console.error(`[production/onHold] WA gateway send-message failed (attempt ${attempt}/${MAX_ATTEMPTS}): ${resp.status}`);

      // Don't retry on client-side errors (4xx)
      if (resp.status >= 400 && resp.status < 500) break;

    } catch (err) {
      const reason = err.name === 'AbortError' ? 'request timed out (60s)' : err.message;
      console.error(`[production/onHold] WA notification error (attempt ${attempt}/${MAX_ATTEMPTS}): ${reason}`);
    }

    if (attempt < MAX_ATTEMPTS) {
      await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    }
  }

  console.error('[production/onHold] WA notification gave up after all attempts');
}

/* ── Send notification to customer after pengantaran_at + delay ──────── */
// items = array of { id, nama_item } untuk grouping per no_nota
async function sendPengantaranNotificationToCustomer({
  no_nota,
  customer_nama,
  customer_telepon,
  items, // array of { id, nama_item }
  outlet,
  total_tagihan,
  pembayaran,
  custom_text, // optional: override generated message
}) {
  const waUrl = (process.env.ALORA_WA_URL || 'http://43.129.37.205:3000').replace(/\/$/, '');
  const waSession = process.env.ALORA_WA_CLEANOX_SESSION || 'cleanox';

  if (!waUrl || !waSession) {
    console.warn('[production/pengantaranNotif] WA gateway env vars not set, skipping');
    return { success: false, reason: 'WA gateway not configured' };
  }

  const recipient = formatWaRecipient(customer_telepon);
  if (!recipient || recipient.length < 10) {
    console.warn(`[production/pengantaranNotif] Invalid phone: ${customer_telepon}`);
    return { success: false, reason: 'Invalid phone number' };
  }

  const waLink = OUTLET_WHATSAPP_LINK[outlet] || '#';
  const isLunas = (pembayaran || '').toLowerCase() === 'lunas';
  const formattedTagihan = total_tagihan
    ? `Rp ${Number(total_tagihan).toLocaleString('id-ID')}`
    : 'Rp _';

  // Format items as list
  const itemList = items.map((it, idx) => `${idx + 1}. ${it.nama_item || '-'}`).join('\n');

  let text;
  if (isLunas) {
    text =
      `Halo Kak, Kami dari Cleanox by Waschen 😊\n` +
      `Khusus layanan pencucian item besar seperti karpet, stroller, boneka, dll.\n\n` +
      `Minox ingin menginformasikan bahwa item Kakak sudah selesai diproses & siap diambil di ${outlet || '-'} 🙌\n\n` +
      `Detail:\n` +
      `* Nama: ${customer_nama || '-'}\n` +
      `* No. Nota: ${no_nota || '-'}\n` +
      `* Item:\n${itemList}\n` +
      `* Status: Lunas\n\n` +
      `Item bisa langsung diambil atau dijadwalkan pengantaran 🚚\n` +
      `Jadwal pengantaran:\n` +
      `* Selasa\n` +
      `* Kamis\n` +
      `* Sabtu\n\n` +
      `Mohon konfirmasinya agar item tetap dalam kondisi fresh & siap digunakan ✨\n` +
      `Terima kasih 🙏`;
  } else {
    text =
      `Halo Kak, Kami dari Cleanox by Waschen 😊\n` +
      `Khusus layanan pencucian item besar seperti karpet, stroller, boneka, dll.\n\n` +
      `Minox ingin menginformasikan bahwa item Kakak sudah selesai diproses & siap diambil di ${outlet || '-'} 🙌\n\n` +
      `Detail:\n` +
      `* Nama: ${customer_nama || '-'}\n` +
      `* No. Nota: ${no_nota || '-'}\n` +
      `* Item:\n${itemList}\n` +
      `* Total Tagihan: ${formattedTagihan}\n\n` +
      `Untuk mempercepat proses pengambilan, Kakak bisa langsung konfirmasi pembayaran melalui WhatsApp cabang di bawah ini ya 👇\n` +
      `👉 ${waLink}\n\n` +
      `Setelah pembayaran, item bisa langsung diambil atau dijadwalkan pengantaran 🚚\n\n` +
      `Jadwal pengantaran:\n` +
      `* Selasa\n` +
      `* Kamis\n` +
      `* Sabtu\n\n` +
      `Catatan:\n` +
      `Item akan diprioritaskan untuk pengantaran setelah pembayaran dikonfirmasi ya Kak 🙏\n\n` +
      `Terima kasih 🙏`;
  }

  // Allow admin to override the generated text with a custom message
  if (custom_text && typeof custom_text === 'string' && custom_text.trim()) {
    text = custom_text.trim();
  }

  const body = {
    session: waSession,
    to: recipient,
    message: text,
  };

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 60000); // 60s

    const resp = await fetch(`${waUrl}/api/send-message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (resp.ok) {
      console.log(`[production/pengantaranNotif] Sent to ${recipient} (no_nota: ${no_nota}, items: ${items.length})`);
      return { success: true };
    }

    const errText = await resp.text().catch(() => '(no body)');
    console.error(`[production/pengantaranNotif] WA gateway failed: ${resp.status} - ${errText}`);
    return { success: false, reason: `WA gateway error: ${resp.status}` };
  } catch (err) {
    const reason = err.name === 'AbortError' ? 'timeout (60s)' : err.message;
    console.error(`[production/pengantaranNotif] Error: ${reason}`);
    return { success: false, reason };
  }
}

/* ── Scheduler: check pengantaran_at + delay and send notification ──── */
export async function runPengantaranNotificationScheduler() {
  const waUrl = process.env.ALORA_WA_URL;
  const waSession = process.env.ALORA_WA_CLEANOX_SESSION;

  if (!waUrl || !waSession) {
    return; // WA gateway not configured, skip silently
  }

  try {
    // Find items where:
    // - pengantaran_at is NOT NULL
    // - pengantaran_at + delay <= NOW()
    // - notif_pengantaran_sent_at IS NULL (not yet notified)
    // - pengantaran_at >= NOTIF_START_CUTOFF (hanya data setelah 16:40 WIB 4 Mei 2026)
    const [rows] = await waschenPool.query(
      `SELECT
        c.id, c.order_no AS no_nota, c.customer_name AS customer_nama, c.customer_phone AS customer_telepon,
        c.service_name AS nama_item, ${OUTLET_SQL} AS outlet,
        ${PAYMENT_FIELDS_SQL}, c.pengantaran_at
       FROM ${ITEM_FROM_SQL}
       WHERE c.pengantaran_at IS NOT NULL
         AND DATE_ADD(c.pengantaran_at, INTERVAL ? MINUTE) <= NOW()
         AND c.pengantaran_at >= ?
         AND c.notif_pengantaran_sent_at IS NULL
         AND c.source = 'POS'
       LIMIT 50`,
      [NOTIF_DELAY_MINUTES, NOTIF_START_CUTOFF]
    );

    if (rows.length === 0) return;

    console.log(`[production/scheduler] Found ${rows.length} items for pengantaran notification`);

    // Group by no_nota
    const grouped = {};
    for (const row of rows) {
      const key = row.no_nota || `__no_nota_${row.id}`;
      if (!grouped[key]) {
        grouped[key] = {
          no_nota: row.no_nota,
          customer_nama: row.customer_nama,
          customer_telepon: row.customer_telepon,
          outlet: row.outlet,
          total_tagihan: row.total_tagihan,
          pembayaran: row.pembayaran,
          items: [],
        };
      }
      grouped[key].items.push({ id: row.id, nama_item: row.nama_item });
    }

    // Send 1 notification per no_nota
    for (const group of Object.values(grouped)) {
      const result = await sendPengantaranNotificationToCustomer({
        no_nota: group.no_nota,
        customer_nama: group.customer_nama,
        customer_telepon: group.customer_telepon,
        items: group.items,
        outlet: group.outlet,
        total_tagihan: group.total_tagihan,
        pembayaran: group.pembayaran,
      });

      if (result.success) {
        // Mark all items in this no_nota as sent
        const ids = group.items.map((it) => it.id);
        if (ids.length > 0) {
          await waschenPool.query(
            `UPDATE ${ITEM_TABLE}
             SET notif_pengantaran_sent_at = NOW()
             WHERE id IN (${ids.map(() => '?').join(', ')})`,
            ids
          );
        }
      } else {
        console.warn(`[production/scheduler] Failed to notify no_nota ${group.no_nota}: ${result.reason}`);
      }
    }
  } catch (err) {
    console.error('[production/scheduler] Error:', err.message);
  }
}

/* ── SSE client store ─────────────────────────────────── */
const sseClients = new Set();

export const subscribeEvents = (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  sseClients.add(res);
  req.on('close', () => sseClients.delete(res));
};

const broadcast = (payload) => {
  const msg = `data: ${JSON.stringify(payload)}\n\n`;
  for (const client of sseClients) client.write(msg);
};

const STATUS_VALUES = ['Pickup', 'Cuci Jemur', 'Packing', 'Pengantaran'];
const FILTER_STATUS_VALUES = [...STATUS_VALUES, 'Tertunda'];

/* ── Get distinct outlets ─────────────────────────────── */
export const getOutlets = async (_req, res) => {
  try {
    const [rows] = await waschenPool.query(
      `SELECT DISTINCT ${OUTLET_SQL} AS outlet
       FROM ${ITEM_TABLE} c
       WHERE c.outlet_name IS NOT NULL AND c.outlet_name <> ''
       ORDER BY outlet`
    );
    return res.json({ outlets: rows.map((r) => r.outlet) });
  } catch (err) {
    console.error('[production/getOutlets]', err.message);
    return res.status(500).json({ message: 'Gagal mengambil data outlet' });
  }
};

/* ── Get employees (for tracking modal) — role 'produksi' or 'cleanox' ── */
export const getEmployees = async (_req, res) => {
  try {
    const [roles] = await cleanoxPool.query(
      `SELECT employee_id FROM mst_role WHERE role IN ('produksi', 'cleanox')`
    );
    const employeeIds = roles.map(r => r.employee_id);

    if (employeeIds.length === 0) {
      return res.json({ employees: [] });
    }

    const [rows] = await aloraPool.query(
      `SELECT u.id, u.name 
       FROM users u
       INNER JOIN mst_employee e ON u.id = e.employee_id
       WHERE u.id IN (?) 
         AND u.name <> 'Tim Produksi Cleanox' 
         AND e.exit_date IS NULL 
       ORDER BY u.name`,
      [employeeIds]
    );
    return res.json({ employees: rows });
  } catch (err) {
    console.error('[production/getEmployees]', err.message);
    return res.status(500).json({ message: 'Gagal mengambil data karyawan' });
  }
};

/* ── Get production data — per ITEM (not per nota) ────── */
export const getData = async (req, res) => {
  const {
    date_start,
    date_end,
    outlet,
    date_field = 'tgl_terima',
    sort_key,
    sort_dir,
    page = 1,
    limit = 25,
    search,
    status,
  } = req.query;

  if (!date_start || !date_end) {
    return res.status(400).json({ message: 'Parameter date_start dan date_end wajib diisi' });
  }

  const pageNum = Math.max(1, parseInt(page, 10));
  const limitNum = Math.min(200, Math.max(1, parseInt(limit, 10)));
  const offset = (pageNum - 1) * limitNum;

  const dateFieldSafe = date_field === 'tgl_selesai' ? DATE_FIELD_SQL.tgl_selesai : DATE_FIELD_SQL.tgl_terima;
  const sortFieldSafe = Object.hasOwn(DATE_FIELD_SQL, sort_key) ? DATE_FIELD_SQL[sort_key] : dateFieldSafe;
  const sortDirSafe = sort_dir === 'asc' ? 'ASC' : 'DESC';
  const outletWhere = outlet ? `AND ${OUTLET_SQL} = ?` : '';
  const outletParams = outlet ? [outlet] : [];
  const dateParams = [date_start, date_end];
  const searchTerm = typeof search === 'string' ? search.trim().toLowerCase() : '';
  const searchWhere = searchTerm
    ? `AND (
      LOWER(COALESCE(c.order_no, '')) LIKE ?
      OR LOWER(COALESCE(c.customer_name, '')) LIKE ?
      OR LOWER(COALESCE(${OUTLET_SQL}, '')) LIKE ?
      OR LOWER(COALESCE(c.service_name, '')) LIKE ?
      OR LOWER(COALESCE(c.status, '')) LIKE ?
    )`
    : '';
  const searchParams = searchTerm ? Array(5).fill(`%${searchTerm}%`) : [];
  const statusTokens = typeof status === 'string'
    ? status.split(',').map((s) => s.trim()).filter((s) => FILTER_STATUS_VALUES.includes(s))
    : [];
  const includeHold = statusTokens.includes('Tertunda');
  const statusList = statusTokens.filter((s) => STATUS_VALUES.includes(s));
  let statusWhere = '';
  const statusParams = [];
  if (statusTokens.length > 0) {
    if (includeHold && statusList.length > 0) {
      statusWhere = `AND ((c.status IN (${statusList.map(() => '?').join(', ')})) OR COALESCE(c.on_hold, 0) = 1 OR c.status = 'Tertunda')`;
      statusParams.push(...statusList);
    } else if (includeHold) {
      statusWhere = "AND (COALESCE(c.on_hold, 0) = 1 OR c.status = 'Tertunda')";
    } else if (statusList.length > 0) {
      statusWhere = `AND c.status IN (${statusList.map(() => '?').join(', ')}) AND COALESCE(c.on_hold, 0) = 0`;
      statusParams.push(...statusList);
    }
  }

  const baseWhere = `
    DATE(${dateFieldSafe}) BETWEEN DATE(?) AND DATE(?)
    AND LOWER(COALESCE(c.customer_name,'')) NOT LIKE '%dummy%'
    AND LOWER(COALESCE(c.customer_name,'')) NOT LIKE '%test%'
    AND LOWER(COALESCE(c.customer_name,'')) NOT LIKE '%haji%'
    AND LOWER(COALESCE(c.customer_name,'')) NOT LIKE '%tni%'
    AND LOWER(COALESCE(c.service_name,'')) NOT LIKE '%haji%'
    AND LOWER(COALESCE(c.service_name,'')) NOT LIKE '%tni%'
    ${outletWhere}
    ${searchWhere}
    ${statusWhere}
  `;

  const statsQuery = `SELECT COUNT(*) AS total FROM ${ITEM_FROM_SQL} WHERE ${baseWhere}`;

  const dataQuery = `
    SELECT ${LIST_FIELDS_SQL}
    FROM ${ITEM_FROM_SQL}
    WHERE ${baseWhere}
    ORDER BY ${sortFieldSafe} ${sortDirSafe}, c.order_no DESC, c.service_name
    LIMIT ? OFFSET ?
  `;

  const params = [...dateParams, ...outletParams, ...searchParams, ...statusParams];

  try {
    const [statsResult, dataResult] = await Promise.all([
      waschenPool.query(statsQuery, params),
      waschenPool.query(dataQuery, [...params, limitNum, offset]),
    ]);

    const total = Number(statsResult[0][0]?.total || 0);

    return res.json({
      data: dataResult[0],
      stats: { total },
      pagination: {
        total,
        page: pageNum,
        limit: limitNum,
        totalPages: Math.ceil(total / limitNum),
      },
    });
  } catch (err) {
    console.error('[production/getData]', err.message);
    return res.status(500).json({ message: 'Gagal mengambil data', error: err.message });
  }
};

/* ── Get tracking detail for one item row ─────────────── */
export const getTracking = async (req, res) => {
  const { id } = req.query;
  if (!id) {
    return res.status(400).json({ message: 'id wajib diisi' });
  }

  try {
    const [rows] = await waschenPool.query(
      `SELECT ${TRACKING_FIELDS_SQL}
      FROM ${ITEM_FROM_SQL}
      WHERE c.id = ?`,
      [id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ message: 'Data tidak ditemukan' });
    }

    const row = rows[0];
    // Parse JSON fields safely
    const parseJson = (v) => {
      if (!v) return [];
      if (Array.isArray(v)) return v;
      try { return JSON.parse(v); } catch { return []; }
    };
    row.pickup_by = parseJson(row.pickup_by);
    row.cuci_jemur_by = parseJson(row.cuci_jemur_by);
    row.packing_by = parseJson(row.packing_by);
    row.pengantaran_by = parseJson(row.pengantaran_by);

    // Check if ALL items under same no_nota are fully complete (pengantaran_at filled)
    let all_nota_complete = false;
    if (row.no_nota) {
      const [[notaStats]] = await waschenPool.query(
        `SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN pengantaran_at IS NOT NULL THEN 1 ELSE 0 END) AS done
         FROM ${ITEM_TABLE}
         WHERE order_no = ?`,
        [row.no_nota]
      );
      const total = Number(notaStats?.total || 0);
      const done = Number(notaStats?.done || 0);
      all_nota_complete = total > 0 && done === total;
    } else {
      // Single item with no nota — complete if this item itself has pengantaran_at
      all_nota_complete = !!row.pengantaran_at;
    }

    return res.json({ tracking: { ...row, all_nota_complete } });
  } catch (err) {
    console.error('[production/getTracking]', err.message);
    return res.status(500).json({ message: 'Gagal mengambil data tracking' });
  }
};

/* ── Update tracking stage ────────────────────────────── */
const STAGE_COLUMNS = {
  Pickup: { by: 'pickup_by', at: 'pickup_at' },
  'Cuci Jemur': { by: 'cuci_jemur_by', at: 'cuci_jemur_at' },
  Packing: { by: 'packing_by', at: 'packing_at' },
  Pengantaran: { by: 'pengantaran_by', at: 'pengantaran_at' },
};

const VALID_STATUSES = STATUS_VALUES;

export const updateTracking = async (req, res) => {
  const { id, stage, employee_names, timestamp } = req.body;

  if (!id || !stage) {
    return res.status(400).json({ message: 'id dan stage wajib diisi' });
  }
  if (!STAGE_COLUMNS[stage]) {
    return res.status(400).json({ message: 'Stage tidak valid' });
  }
  if (!Array.isArray(employee_names) || employee_names.length === 0) {
    return res.status(400).json({ message: 'employee_names wajib diisi (array)' });
  }

  const col = STAGE_COLUMNS[stage];
  const ts = timestamp || new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');

  const newStatus = stage;

  try {
    const [[currentRow]] = await waschenPool.query(
      `SELECT id, is_continue AS isContinue FROM ${ITEM_TABLE} WHERE id = ?`,
      [id]
    );

    if (!currentRow) {
      return res.status(404).json({ message: 'Data tidak ditemukan' });
    }

    const isProduksi = ['cleanox', 'produksi'].includes(req.user?.role);
    const isRejected = currentRow.isContinue === 0 || currentRow.isContinue === '0';
    if (isProduksi && isRejected) {
      return res.status(403).json({ message: 'Item dibatalkan frontliner. Tim produksi tidak dapat melanjutkan progres.' });
    }

    const setClauses = [
      `${col.by} = ?`,
      `${col.at} = ?`,
      'status = ?',
      'on_hold = 0',
      'updated_by = ?',
      'updated_at = NOW()',
    ];
    const updateParams = [JSON.stringify(employee_names), ts, newStatus, employee_names.join(', ')];

    // Deadline tahap Cuci Jemur = 10 hari dari timestamp saat disimpan.
    if (stage === 'Cuci Jemur') {
      setClauses.push('cuci_jemur_deadline_at = DATE_ADD(?, INTERVAL 10 DAY)');
      updateParams.push(ts);
    }

    const [result] = await waschenPool.query(
      `UPDATE ${ITEM_TABLE}
       SET ${setClauses.join(', ')}
       WHERE id = ?`,
      [...updateParams, id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'Data tidak ditemukan' });
    }

    // Fetch updated row to get no_nota/nama_item for SSE payload
    const [[updatedRow]] = await waschenPool.query(
      `SELECT ${ITEM_SUMMARY_SQL} FROM ${ITEM_TABLE} c WHERE c.id = ?`,
      [id]
    );

    const payload = {
      id, no_nota: updatedRow?.no_nota, nama_item: updatedRow?.nama_item, stage,
      on_hold: updatedRow?.on_hold ?? 0,
      isContinue: updatedRow?.isContinue ?? null,
      continue_by: updatedRow?.continue_by || null,
      catatan_cuci_jemur: updatedRow?.catatan_cuci_jemur || null,
      cuci_jemur_deadline_at: updatedRow?.cuci_jemur_deadline_at || null,
      employee_names, timestamp: ts,
      status: newStatus,
      updated_at: new Date().toISOString(),
    };
    broadcast(payload);

    return res.json({ message: 'Tracking berhasil diupdate', ...payload });
  } catch (err) {
    console.error('[production/updateTracking]', err.message);
    return res.status(500).json({ message: 'Gagal mengupdate tracking', error: err.message });
  }
};
/* ── Clear (delete) a tracking stage — admin only ───────── */
const STAGE_ORDER = ['Pickup', 'Cuci Jemur', 'Packing', 'Pengantaran'];

export const clearTracking = async (req, res) => {
  const { id, stage } = req.body;
  if (!id || !stage) {
    return res.status(400).json({ message: 'id dan stage wajib diisi' });
  }
  if (!STAGE_COLUMNS[stage]) {
    return res.status(400).json({ message: 'Stage tidak valid' });
  }
  if (!req.user?.isManagement) {
    return res.status(403).json({ message: 'Hanya management yang bisa menghapus progres' });
  }

  // Cascade: clear this stage AND all stages after it
  const stageIdx = STAGE_ORDER.indexOf(stage);
  const stagesToClear = STAGE_ORDER.slice(stageIdx);

  // Build SET clauses for each cleared stage
  const setClauses = ['updated_by = ?', 'updated_at = NOW()'];
  const params = [req.user?.name || req.user?.username || 'admin'];

  for (const s of stagesToClear) {
    const col = STAGE_COLUMNS[s];
    setClauses.push(`${col.by} = NULL`, `${col.at} = NULL`);
    if (s === 'Cuci Jemur') setClauses.push('cuci_jemur_deadline_at = NULL');
  }

  // New status = the stage just before the one being cleared, or NULL if clearing Pickup
  const prevStage = stageIdx > 0 ? STAGE_ORDER[stageIdx - 1] : null;
  setClauses.push('status = ?');
  params.push(prevStage);

  // Also reset on_hold / isContinue if Cuci Jemur or earlier is cleared
  if (stageIdx <= 1) {
    setClauses.push('on_hold = 0', 'is_continue = NULL', 'continue_by = NULL', 'continue_at = NULL', 'continue_note = NULL');
  }

  params.push(id);

  try {
    const [result] = await waschenPool.query(
      `UPDATE ${ITEM_TABLE} SET ${setClauses.join(', ')} WHERE id = ?`,
      params
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'Data tidak ditemukan' });
    }

    const [[updatedRow]] = await waschenPool.query(
      `SELECT ${ITEM_SUMMARY_SQL} FROM ${ITEM_TABLE} c WHERE c.id = ?`,
      [id]
    );

    const payload = {
      id,
      no_nota: updatedRow?.no_nota,
      nama_item: updatedRow?.nama_item,
      stage,
      cleared: true,
      cascaded: stagesToClear,
      on_hold: updatedRow?.on_hold ?? 0,
      isContinue: updatedRow?.isContinue ?? null,
      continue_by: updatedRow?.continue_by || null,
      catatan_cuci_jemur: updatedRow?.catatan_cuci_jemur || null,
      cuci_jemur_deadline_at: updatedRow?.cuci_jemur_deadline_at || null,
      status: updatedRow?.status || null,
      updated_at: new Date().toISOString(),
    };
    broadcast(payload);

    return res.json({ message: `Progres ${stage} berhasil dihapus`, ...payload });
  } catch (err) {
    console.error('[production/clearTracking]', err.message);
    return res.status(500).json({ message: 'Gagal menghapus progres', error: err.message });
  }
};

/* ── Update / delete catatan_by_cleanox ───────────────── */
export const updateCatatan = async (req, res) => {
  const { id, catatan } = req.body;

  if (!id) {
    return res.status(400).json({ message: 'id wajib diisi' });
  }

  // catatan can be empty string (to clear/delete)
  const catatanValue = catatan !== undefined ? catatan : null;

  try {
    const [result] = await waschenPool.query(
      `UPDATE ${ITEM_TABLE}
       SET cleanox_note = ?, updated_at = NOW()
       WHERE id = ?`,
      [catatanValue || null, id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'Data tidak ditemukan' });
    }

    return res.json({ message: 'Catatan berhasil diupdate', catatan: catatanValue || null });
  } catch (err) {
    console.error('[production/updateCatatan]', err.message);
    return res.status(500).json({ message: 'Gagal mengupdate catatan', error: err.message });
  }
};

/* ── On-hold request from Cleanox (Cuci Jemur) ───────── */
export const requestOnHold = async (req, res) => {
  const { id } = req.body;
  if (!id) {
    return res.status(400).json({ message: 'id wajib diisi' });
  }

  if (req.user?.role !== 'produksi' && !req.user?.isManagement) {
    return res.status(403).json({ message: 'Hanya produksi/management yang bisa mengajukan on hold' });
  }

  try {
    const holdBy = req.user?.name || req.user?.username || 'system';
    const [result] = await waschenPool.query(
      `UPDATE ${ITEM_TABLE}
       SET on_hold = 1,
           is_continue = NULL,
           continue_by = NULL,
           continue_at = NULL,
           continue_note = NULL,
           hold_by = ?,
           hold_at = NOW(),
           updated_by = ?,
           updated_at = NOW()
       WHERE id = ?`,
      [holdBy, holdBy, id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'Data tidak ditemukan' });
    }

    const [[updatedRow]] = await waschenPool.query(
      `SELECT ${ITEM_SUMMARY_SQL}, ${OUTLET_SQL} AS outlet, c.customer_name AS customer_nama
       FROM ${ITEM_TABLE} c WHERE c.id = ?`,
      [id]
    );

    const payload = {
      id,
      no_nota: updatedRow?.no_nota,
      nama_item: updatedRow?.nama_item,
      on_hold: updatedRow?.on_hold ?? 1,
      isContinue: updatedRow?.isContinue ?? null,
      cuci_jemur_deadline_at: updatedRow?.cuci_jemur_deadline_at || null,
      status: updatedRow?.on_hold ? 'Tertunda' : updatedRow?.status,
      updated_at: new Date().toISOString(),
    };
    broadcast(payload);

    // Send WA notification to production group (fire-and-forget)
    sendOnHoldWaNotification({
      id,
      no_nota: updatedRow?.no_nota,
      customer_nama: updatedRow?.customer_nama,
      nama_item: updatedRow?.nama_item,
      outlet: updatedRow?.outlet,
    });

    return res.json({ message: 'Item di-hold', ...payload });
  } catch (err) {
    console.error('[production/requestOnHold]', err.message);
    return res.status(500).json({ message: 'Gagal mengajukan on hold', error: err.message });
  }
};

/* ── Frontliner decision (Lanjut/Batal) ─────────────── */
export const decideCuciJemur = async (req, res) => {
  const { id, decision, catatan } = req.body;
  if (!id || !decision) {
    return res.status(400).json({ message: 'id dan decision wajib diisi' });
  }
  if (!['lanjut', 'batal'].includes(String(decision).toLowerCase())) {
    return res.status(400).json({ message: 'decision harus lanjut atau batal' });
  }
  if (req.user?.role !== 'frontliner' && !req.user?.isManagement) {
    return res.status(403).json({ message: 'Hanya frontliner/management yang bisa melakukan keputusan' });
  }

  const isContinue = String(decision).toLowerCase() === 'lanjut' ? 1 : 0;
  const statusValue = 'Cuci Jemur';

  try {
    const [result] = await waschenPool.query(
      `UPDATE ${ITEM_TABLE}
       SET on_hold = 0,
           is_continue = ?,
           continue_by = ?,
           continue_at = NOW(),
           continue_note = ?,
           status = ?,
           updated_by = ?,
           updated_at = NOW()
       WHERE id = ?`,
      [
        isContinue,
        req.user?.name || req.user?.username || 'frontliner',
        catatan || null,
        statusValue,
        req.user?.name || req.user?.username || 'frontliner',
        id,
      ]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'Data tidak ditemukan' });
    }

    const [[updatedRow]] = await waschenPool.query(
      `SELECT ${ITEM_SUMMARY_SQL} FROM ${ITEM_TABLE} c WHERE c.id = ?`,
      [id]
    );

    const payload = {
      id,
      no_nota: updatedRow?.no_nota,
      nama_item: updatedRow?.nama_item,
      on_hold: updatedRow?.on_hold ?? 0,
      isContinue: updatedRow?.isContinue ?? isContinue,
      continue_by: updatedRow?.continue_by || null,
      catatan_cuci_jemur: updatedRow?.catatan_cuci_jemur || null,
      cuci_jemur_deadline_at: updatedRow?.cuci_jemur_deadline_at || null,
      status: updatedRow?.on_hold ? 'Tertunda' : statusValue,
      updated_at: new Date().toISOString(),
    };
    broadcast(payload);

    return res.json({ message: 'Keputusan tersimpan', ...payload });
  } catch (err) {
    console.error('[production/decideCuciJemur]', err.message);
    return res.status(500).json({ message: 'Gagal menyimpan keputusan', error: err.message });
  }
};

/* ── Delete item(s) — admin only ─────────────────────── */
export const deleteItem = async (req, res) => {
  const { id, scope } = req.body; // scope: 'item' | 'nota'
  if (!id) {
    return res.status(400).json({ message: 'id wajib diisi' });
  }
  if (!req.user?.isManagement) {
    return res.status(403).json({ message: 'Hanya management yang bisa menghapus item' });
  }

  try {
    // First get the item to know its no_nota
    const [[item]] = await waschenPool.query(
      `SELECT id, order_no AS no_nota, service_name AS nama_item, customer_name AS customer_nama FROM ${ITEM_TABLE} WHERE id = ?`,
      [id]
    );
    if (!item) {
      return res.status(404).json({ message: 'Data tidak ditemukan' });
    }

    let deletedCount = 0;
    let deletedIds = [];

    if (scope === 'nota' && item.no_nota) {
      // Delete all items with same order_no
      const [toDelete] = await waschenPool.query(
        `SELECT id FROM ${ITEM_TABLE} WHERE order_no = ?`,
        [item.no_nota]
      );
      deletedIds = toDelete.map((r) => r.id);
      const [result] = await waschenPool.query(
        `DELETE FROM ${ITEM_TABLE} WHERE order_no = ?`,
        [item.no_nota]
      );
      deletedCount = result.affectedRows;
    } else {
      // Delete single item
      const [result] = await waschenPool.query(
        `DELETE FROM ${ITEM_TABLE} WHERE id = ?`,
        [id]
      );
      deletedCount = result.affectedRows;
      deletedIds = [id];
    }

    if (deletedCount === 0) {
      return res.status(404).json({ message: 'Data tidak ditemukan' });
    }

    // Broadcast deletion for each deleted id
    for (const delId of deletedIds) {
      broadcast({ id: delId, deleted: true });
    }

    return res.json({
      message: scope === 'nota'
        ? `${deletedCount} item dalam nota berhasil dihapus`
        : 'Item berhasil dihapus',
      deleted_count: deletedCount,
    });
  } catch (err) {
    console.error('[production/deleteItem]', err.message);
    return res.status(500).json({ message: 'Gagal menghapus item', error: err.message });
  }
};

/* ── Check how many items share the same no_nota ──────── */
export const getNotaItemCount = async (req, res) => {
  const { id } = req.query;
  if (!id) return res.status(400).json({ message: 'id wajib diisi' });

  try {
    const [[item]] = await waschenPool.query(
      `SELECT order_no AS no_nota FROM ${ITEM_TABLE} WHERE id = ?`,
      [id]
    );
    if (!item) return res.status(404).json({ message: 'Data tidak ditemukan' });

    let count = 1;
    if (item.no_nota) {
      const [[result]] = await waschenPool.query(
        `SELECT COUNT(*) AS cnt FROM ${ITEM_TABLE} WHERE order_no = ?`,
        [item.no_nota]
      );
      count = Number(result?.cnt || 1);
    }

    return res.json({ no_nota: item.no_nota, count });
  } catch (err) {
    console.error('[production/getNotaItemCount]', err.message);
    return res.status(500).json({ message: 'Gagal mengambil data' });
  }
};

/* ── Manual customer notification (Admin only) ───────── */
export const sendManualCustomerNotification = async (req, res) => {
  const { id, custom_text } = req.body;
  if (!id) return res.status(400).json({ message: 'id wajib diisi' });

  if (!req.user?.isManagement) {
    return res.status(403).json({ message: 'Hanya management yang bisa mengirim notifikasi manual' });
  }

  try {
    // Look up the item
    const [[main]] = await waschenPool.query(
      `SELECT c.id, c.order_no AS no_nota, c.customer_name AS customer_nama, c.customer_phone AS customer_telepon,
              c.service_name AS nama_item, ${OUTLET_SQL} AS outlet,
              ${PAYMENT_FIELDS_SQL}
       FROM ${ITEM_FROM_SQL} WHERE c.id = ?`,
      [id]
    );
    if (!main) return res.status(404).json({ message: 'Data tidak ditemukan' });

    // Group all items sharing the same no_nota
    let items;
    if (main.no_nota) {
      const [grouped] = await waschenPool.query(
        `SELECT id, service_name AS nama_item FROM ${ITEM_TABLE} WHERE order_no = ?`,
        [main.no_nota]
      );
      items = grouped.length > 0 ? grouped : [{ id: main.id, nama_item: main.nama_item }];
    } else {
      items = [{ id: main.id, nama_item: main.nama_item }];
    }

    const result = await sendPengantaranNotificationToCustomer({
      no_nota: main.no_nota,
      customer_nama: main.customer_nama,
      customer_telepon: main.customer_telepon,
      items,
      outlet: main.outlet,
      total_tagihan: main.total_tagihan,
      pembayaran: main.pembayaran,
      custom_text: custom_text || undefined,
    });

    if (result.success) {
      return res.json({ success: true, message: 'Notifikasi berhasil dikirim' });
    }
    return res.status(500).json({ success: false, message: result.reason || 'Gagal mengirim notifikasi' });
  } catch (err) {
    console.error('[production/sendManualNotif]', err.message);
    return res.status(500).json({ message: 'Server error' });
  }
};

export const getAvailablePeriods = async (req, res) => {
  try {
    // Billing period: tgl_terima >= 26 → belongs to NEXT month's period
    const [rows] = await waschenPool.query(
      `SELECT DISTINCT
         CASE
           WHEN DAY(received_at) >= 26 THEN
             CASE WHEN MONTH(received_at) = 12 THEN YEAR(received_at) + 1 ELSE YEAR(received_at) END
           ELSE YEAR(received_at)
         END AS yr,
         CASE
           WHEN DAY(received_at) >= 26 THEN
             CASE WHEN MONTH(received_at) = 12 THEN 1 ELSE MONTH(received_at) + 1 END
           ELSE MONTH(received_at)
         END AS mo
       FROM ${ITEM_TABLE}
       WHERE received_at IS NOT NULL
       ORDER BY yr DESC, mo DESC`
    );

    // Calculate current active period based on today's date (Jakarta time zone UTC+7)
    const now = new Date(Date.now() + 7 * 60 * 60 * 1000);
    const jktDate = now.getUTCDate();
    const jktMonth = now.getUTCMonth() + 1; // 1-based
    const jktYear = now.getUTCFullYear();

    let activeMonth, activeYear;
    if (jktDate >= 26) {
      if (jktMonth === 12) {
        activeMonth = 1;
        activeYear = jktYear + 1;
      } else {
        activeMonth = jktMonth + 1;
        activeYear = jktYear;
      }
    } else {
      activeMonth = jktMonth;
      activeYear = jktYear;
    }

    const exists = rows.some(r => Number(r.yr) === activeYear && Number(r.mo) === activeMonth);
    if (!exists) {
      rows.push({ yr: activeYear, mo: activeMonth });
      rows.sort((a, b) => b.yr - a.yr || b.mo - a.mo);
    }

    return res.json({ periods: rows });
  } catch (err) {
    console.error('[production/getAvailablePeriods]', err.message);
    return res.status(500).json({ message: 'Gagal mengambil data periode', error: err.message });
  }
};