import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import multer from 'multer';
import sharp from 'sharp';
import jwt from 'jsonwebtoken';
import { cleanoxPosPool, aloraPool } from '../db/cleanox.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/* ── Storage directory ──────────────────────────────────── */
const STORAGE_BASE = process.env.UPLOAD_BASE_DIR
  ? path.resolve(process.env.UPLOAD_BASE_DIR)
  : path.resolve(__dirname, '../../src/assets');

const TAKEHOME_EVIDENCE_BASE = path.join(STORAGE_BASE, 'worker-takehome-evidence');
if (!fs.existsSync(TAKEHOME_EVIDENCE_BASE)) {
  fs.mkdirSync(TAKEHOME_EVIDENCE_BASE, { recursive: true });
}

const TASK_EVIDENCE_BASE = path.join(STORAGE_BASE, 'worker-task-evidence');

/* ── Remote Prod Fallback URL ───────────────────────────── */
const REMOTE_PROD_URL = (process.env.CLEANOX_PROD_API_URL || 'https://app.cleanoxindonesia.com').replace(/\/$/, '');

/* ── Stages Configuration ───────────────────────────────── */
export const TAKEHOME_STAGE_ORDER = [
  'diambil',
  'dicuci',
  'packing',
  'pengantaran',
];

export const TAKEHOME_STAGE_LABELS = {
  diambil: 'Diambil',
  dicuci: 'Dicuci',
  packing: 'Packing',
  pengantaran: 'Pengantaran',
};

function isValidStage(stage) {
  return TAKEHOME_STAGE_ORDER.includes(String(stage || '').trim().toLowerCase());
}

function stageColumns(stage) {
  const s = String(stage || '').trim().toLowerCase();
  return {
    by: `${s}_by`,
    at: `${s}_at`,
    file: `${s}_photo_file`,
    path: `${s}_photo_path`,
  };
}

function parseWorkersJson(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === 'object') return Array.isArray(value) ? value : [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseWorkersBody(input, defaultWorker = null) {
  let list = [];
  if (Array.isArray(input)) list = input;
  else if (typeof input === 'string') {
    try {
      const parsed = JSON.parse(input);
      if (Array.isArray(parsed)) list = parsed;
      else if (parsed) list = [parsed];
    } catch {
      list = input.split(',').map((name) => ({ employee_name: name.trim() }));
    }
  } else if (input && typeof input === 'object') {
    list = [input];
  }

  const normalized = list
    .map((item) => {
      if (typeof item === 'string') {
        const trimmed = item.trim();
        return trimmed ? { employee_id: null, employee_name: trimmed } : null;
      }
      const id = item?.employee_id != null && Number(item.employee_id) > 0 ? Number(item.employee_id) : null;
      const name = String(item?.employee_name || item?.full_name || item?.name || '').trim();
      if (!name) return null;
      return { employee_id: id, employee_name: name };
    })
    .filter(Boolean);

  if (normalized.length === 0 && defaultWorker?.employee_name) {
    normalized.push({
      employee_id: defaultWorker.employee_id || null,
      employee_name: defaultWorker.employee_name,
    });
  }
  return normalized;
}

function formatMysqlDateTime(value) {
  if (!value) return new Date().toISOString().slice(0, 19).replace('T', ' ');
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    const match = String(value).match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)/);
    if (match) return `${match[1]} ${match[2].length === 5 ? `${match[2]}:00` : match[2]}`;
    return new Date().toISOString().slice(0, 19).replace('T', ' ');
  }
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

async function compressImage(buffer) {
  return sharp(buffer)
    .rotate()
    .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 82, mozjpeg: true })
    .toBuffer();
}

/* ── Unit per item ──────────────────────────────────────── */
// Aturan sama dengan cleanox-app (posTakehomeUnits.js): qty 3 pasang sepatu = 3 unit,
// kecuali nota lama yang punya satu baris "per nota" (transaction_item_id = 0).
const MAX_UNITS_PER_ITEM = 200;

function countItemUnits({ qty, unit_label: unitLabel }) {
  const quantity = Number(qty);
  const isMeasured = /meter|^m2$|m²/i.test(String(unitLabel || '').trim());
  if (isMeasured || !Number.isInteger(quantity) || quantity < 1) return 1;
  return Math.min(quantity, MAX_UNITS_PER_ITEM);
}

function estimateItemDays(item) {
  if (Number(item.takehome_days) > 0) return Number(item.takehome_days);
  if (Number(item.sla_hari) > 0) return Number(item.sla_hari);
  if (String(item.duration_unit || '').toLowerCase() === 'hari' && Number(item.duration_value) > 0) {
    return Number(item.duration_value);
  }
  return null;
}

function estimateCompletionDate(serviceDate, days) {
  const date = new Date(serviceDate);
  if (days == null || !serviceDate || Number.isNaN(date.getTime())) return null;
  date.setDate(date.getDate() + days);
  return date.toISOString();
}

function mapProgress(row, fallbackUpdatedAt) {
  const stages = TAKEHOME_STAGE_ORDER.map((stage) => {
    const cols = stageColumns(stage);
    const photoFile = row?.[cols.file] || null;
    // Make sure frontend accesses via /api/cleanox-takehome/evidence/:file
    const photoPath = photoFile ? `/api/cleanox-takehome/evidence/${photoFile}` : (row?.[cols.path] || null);
    const at = row?.[cols.at] || null;
    return {
      key: stage,
      label: TAKEHOME_STAGE_LABELS[stage],
      filled: Boolean(at && (photoFile || photoPath)),
      at,
      by: parseWorkersJson(row?.[cols.by]),
      photo_file: photoFile,
      photo_path: photoPath,
    };
  });
  const nextStage = stages.find((stage) => !stage.filled)?.key || null;
  const savedStatus = row?.status === 'diantar' ? 'packing' : row?.status;
  return {
    id: row?.id || null,
    status: savedStatus || nextStage || 'pengantaran',
    next_stage: nextStage,
    all_complete: !nextStage,
    stages,
    updated_at: row?.updated_at || fallbackUpdatedAt,
  };
}

// Satu baris daftar per unit. Nota lama (progres per nota, 0/0) tampil satu baris per layanan
// dan semua barisnya berbagi progres yang sama.
function buildUnitRows(transaction, items, progressRows) {
  const progressByUnit = new Map(progressRows.map((row) => [`${row.transaction_item_id}-${row.unit_no}`, row]));
  const isWholeNote = progressByUnit.has('0-0');
  const itemList = items.map((item) => ({
    item_id: item.item_id,
    service_name: item.service_name,
    qty: item.qty,
    unit: item.unit_label,
    takehome_days: estimateItemDays(item),
  }));

  const buildRow = (item, { itemId, unitNo, serviceName, quantity }) => {
    const estimatedDays = item ? estimateItemDays(item) : null;
    return {
      ...transaction,
      id: `${transaction.transaction_id}-${item?.item_id ?? 0}-${unitNo}`,
      item_id: itemId,
      unit_no: unitNo,
      service_name: serviceName,
      item_qty: quantity,
      item_unit: item?.unit_label || null,
      items: itemList,
      estimated_days: estimatedDays,
      estimated_completion_date: estimateCompletionDate(transaction.service_date, estimatedDays),
      takehome_progress: mapProgress(progressByUnit.get(`${itemId}-${unitNo}`), transaction.updated_at),
    };
  };

  if (isWholeNote) {
    return (items.length ? items : [null]).map((item) =>
      buildRow(item, { itemId: 0, unitNo: 0, serviceName: item?.service_name || null, quantity: item?.qty ?? null })
    );
  }

  return items.flatMap((item) => {
    const unitCount = countItemUnits(item);
    return Array.from({ length: unitCount }, (_, index) =>
      buildRow(item, {
        itemId: item.item_id,
        unitNo: index + 1,
        serviceName: unitCount > 1 ? `${item.service_name} (${index + 1} dari ${unitCount})` : item.service_name,
        quantity: unitCount > 1 ? 1 : item.qty,
      })
    );
  });
}

// Pencarian yang cocok di data nota menampilkan semua barisnya; selain itu hanya baris layanan yang cocok.
function filterRows(rows, { stage, search }) {
  const keyword = String(search || '').trim().toLowerCase();
  const matches = (value) => String(value || '').toLowerCase().includes(keyword);
  return rows.filter((row) => {
    if (stage && row.takehome_progress.status !== stage) return false;
    if (!keyword) return true;
    const matchesNote = [row.transaction_no, row.customer_name, row.customer_phone, row.customer_address].some(matches);
    return matchesNote || matches(row.service_name);
  });
}

async function unitExists(connection, transactionId, itemId, unitNo) {
  const [[wholeNote]] = await connection.query(
    `SELECT id FROM tr_takehome_progress WHERE transaction_id = ? AND transaction_item_id = 0 LIMIT 1`,
    [transactionId]
  );
  if (wholeNote) return itemId === 0 && unitNo === 0;
  if (!Number.isInteger(itemId) || !Number.isInteger(unitNo) || unitNo < 1) return false;
  const [[item]] = await connection.query(
    `SELECT qty, unit_label FROM tr_transaction_items WHERE id = ? AND transaction_id = ?`,
    [itemId, transactionId]
  );
  return Boolean(item) && unitNo <= countItemUnits(item);
}

// Nota tidak diselesaikan dari sini: penyelesaian (beserta survey) dilakukan di aplikasi pekerja cleanox-app.
async function markTransactionStarted(connection, transactionId, stage) {
  if (stage !== 'diambil') return;
  await connection.query(
    `UPDATE tr_transactions SET status = 'In_Progress', updated_at = NOW() WHERE id = ? AND status = 'Scheduled'`,
    [transactionId]
  );
}

/* ── Multer upload config ───────────────────────────────── */
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 }, // 8MB
  fileFilter: (_req, file, cb) => {
    if (/^image\//.test(file.mimetype) || /\.(jpe?g|png|webp)$/i.test(file.originalname)) {
      return cb(null, true);
    }
    cb(new Error('File evidence harus berupa gambar (JPG, PNG, WEBP)'));
  },
});

export const takeHomeUploadMiddleware = upload.single('photo');

/* ── Get Take Home Workers (Company ID = 3 + Admin) ─────── */
export const getTakeHomeWorkers = async (_req, res) => {
  try {
    const [rows] = await aloraPool.query(
      `SELECT employee_id, full_name, phone_number, email
       FROM mst_employee
       WHERE company_id = 3
         AND exit_date IS NULL
       ORDER BY full_name ASC`
    );

    const workers = (rows || []).map((r) => ({
      employee_id: Number(r.employee_id),
      full_name: r.full_name,
      phone_number: r.phone_number,
      email: r.email,
    }));

    return res.json({ workers });
  } catch (err) {
    console.error('[takehome/getTakeHomeWorkers]', err.message);
    return res.status(500).json({ message: 'Gagal mengambil data pekerja Take Home', error: err.message });
  }
};

/* ── Get Take Home Transactions List ────────────────────── */
export const getTakeHomeTransactions = async (req, res) => {
  try {
    const {
      page = 1,
      limit = 20,
      search = '',
      stage = '',
      status = '',
      date_start = '',
      date_end = '',
    } = req.query;

    const pageNum = Math.max(1, parseInt(page, 10));
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10)));
    const offset = (pageNum - 1) * limitNum;

    const whereClauses = ["t.service_mode = 'take_home'"];
    const params = [];

    if (search && search.trim()) {
      const q = `%${search.trim().toLowerCase()}%`;
      whereClauses.push(
        `(LOWER(COALESCE(t.transaction_no, '')) LIKE ? 
          OR LOWER(COALESCE(t.customer_name, '')) LIKE ? 
          OR LOWER(COALESCE(t.customer_phone, '')) LIKE ?
          OR LOWER(COALESCE(t.customer_address, '')) LIKE ?
          OR EXISTS (
            SELECT 1 FROM tr_transaction_items i JOIN mst_services s ON s.id = i.service_id
            WHERE i.transaction_id = t.id AND LOWER(s.name) LIKE ?))`
      );
      params.push(q, q, q, q, q);
    }

    if (status && status.trim()) {
      whereClauses.push('t.status = ?');
      params.push(status.trim());
    }

    if (date_start && date_start.trim()) {
      whereClauses.push('DATE(t.service_date) >= ?');
      params.push(date_start.trim());
    }
    if (date_end && date_end.trim()) {
      whereClauses.push('DATE(t.service_date) <= ?');
      params.push(date_end.trim());
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

    const [transactionRows] = await cleanoxPosPool.query(
      `SELECT
        t.id AS transaction_id,
        t.transaction_no,
        t.customer_id,
        t.customer_name,
        t.customer_phone,
        t.customer_address,
        t.service_date,
        t.status AS transaction_status,
        t.service_mode,
        t.total_people,
        t.final_amount AS total_price,
        t.subtotal_amount,
        t.notes,
        t.created_at,
        t.updated_at
      FROM tr_transactions t
      ${whereSql}
      ORDER BY t.service_date DESC, t.id DESC`,
      params
    );

    const transactionIds = transactionRows.map((row) => row.transaction_id);
    let itemRows = [];
    let progressRows = [];
    if (transactionIds.length > 0) {
      [itemRows] = await cleanoxPosPool.query(
        `SELECT i.transaction_id, i.id AS item_id, i.qty, i.unit_label, COALESCE(s.name, 'Layanan') AS service_name,
                s.takehome_days, s.sla_hari, s.duration_value, s.duration_unit
         FROM tr_transaction_items i
         LEFT JOIN mst_services s ON s.id = i.service_id
         WHERE i.transaction_id IN (?)
         ORDER BY i.id ASC`,
        [transactionIds]
      );
      [progressRows] = await cleanoxPosPool.query(
        `SELECT * FROM tr_takehome_progress WHERE transaction_id IN (?)`,
        [transactionIds]
      );
    }

    // shortcut: semua nota yang cocok dimuat lalu dipotong per halaman; pindah ke paginasi SQL bila sudah ribuan nota.
    const ofTransaction = (rows, id) => rows.filter((row) => row.transaction_id === id);
    const rows = transactionRows.flatMap((row) =>
      buildUnitRows(row, ofTransaction(itemRows, row.transaction_id), ofTransaction(progressRows, row.transaction_id))
    );
    const matchedRows = filterRows(rows, {
      stage: isValidStage(stage) ? stage.trim().toLowerCase() : '',
      search,
    });
    const total = matchedRows.length;

    return res.json({
      data: matchedRows.slice(offset, offset + limitNum),
      pagination: {
        total,
        page: pageNum,
        limit: limitNum,
        totalPages: Math.ceil(total / limitNum) || 1,
      },
    });
  } catch (err) {
    console.error('[takehome/getTakeHomeTransactions]', err.message);
    return res.status(500).json({ message: 'Gagal mengambil data Take Home', error: err.message });
  }
};

/* ── Get Available Cutoff Periods ───────────────────────── */
export const getTakeHomeAvailablePeriods = async (req, res) => {
  try {
    const [rows] = await cleanoxPosPool.query(
      `SELECT DISTINCT
         CASE
           WHEN DAY(service_date) >= 26 THEN
             CASE WHEN MONTH(service_date) = 12 THEN YEAR(service_date) + 1 ELSE YEAR(service_date) END
           ELSE YEAR(service_date)
         END AS yr,
         CASE
           WHEN DAY(service_date) >= 26 THEN
             CASE WHEN MONTH(service_date) = 12 THEN 1 ELSE MONTH(service_date) + 1 END
           ELSE MONTH(service_date)
         END AS mo
       FROM tr_transactions
       WHERE service_mode = 'take_home' AND service_date IS NOT NULL
       ORDER BY yr DESC, mo DESC`
    );

    const now = new Date(Date.now() + 7 * 60 * 60 * 1000);
    const jktDate = now.getUTCDate();
    const jktMonth = now.getUTCMonth() + 1;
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

    return res.json({
      periods: rows,
      active: { yr: activeYear, mo: activeMonth },
    });
  } catch (err) {
    console.error('[takehome/getTakeHomeAvailablePeriods]', err.message);
    return res.status(500).json({ message: 'Gagal mengambil periode', error: err.message });
  }
};

/* Mencoba tiap URL produksi berurutan; mengirim gambar pertama yang berhasil (tanpa menulis ke disk).
   Mengembalikan true bila gambar sudah dikirim ke client. */
async function streamRemoteEvidence(res, remoteUrls) {
  const prodSecret = process.env.CLEANOX_PROD_SECRET || 'supersecretcleanox!';
  const prodToken = jwt.sign(
    { id: 1, username: 'admin', role: 'admin', isManagement: true, company_id: 1 },
    prodSecret,
    { expiresIn: '2h' }
  );

  for (const url of remoteUrls) {
    try {
      const response = await fetch(url, {
        headers: {
          'Authorization': `Bearer ${prodToken}`,
        },
      });
      if (response.ok) {
        const buffer = Buffer.from(await response.arrayBuffer());
        res.setHeader('Content-Type', response.headers.get('content-type') || 'image/jpeg');
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.send(buffer);
        return true;
      }
    } catch (fetchErr) {
      // try next endpoint
    }
  }
  return false;
}

/* ── Serve Evidence Photo (Pure Streaming Proxy, No Local Disk Write) ── */
export const serveTakeHomeEvidence = async (req, res) => {
  try {
    const rawName = path.basename(req.params.filename || '');
    if (!rawName) return res.status(400).json({ message: 'Nama file tidak valid' });

    // 1. Check if legacy file already exists on local disk
    const localPath = path.join(TAKEHOME_EVIDENCE_BASE, rawName);
    if (fs.existsSync(localPath)) {
      return res.sendFile(localPath);
    }

    // 2. Check if legacy file exists in cleanox-app sibling directory (read-only, no local copy)
    const siblingPaths = [
      path.resolve(__dirname, '../../../../cleanox-app/src/assets/worker-takehome-evidence', rawName),
      path.resolve('d:/Alora Group Indonesia/Alora Group Indonesia/cleanox-app/src/assets/worker-takehome-evidence', rawName),
    ];
    for (const sib of siblingPaths) {
      if (fs.existsSync(sib)) {
        return res.sendFile(sib);
      }
    }

    // 3. Fetch from remote cleanox-app production and stream directly to client
    const wasStreamed = await streamRemoteEvidence(res, [
      `${REMOTE_PROD_URL}/api/pos-transactions/takehome-evidence/${encodeURIComponent(rawName)}`,
      `https://app.cleanoxindonesia.com/api/pos-transactions/takehome-evidence/${encodeURIComponent(rawName)}`,
      `${REMOTE_PROD_URL}/api/mobile-tasks/takehome-file/${encodeURIComponent(rawName)}`,
      `${REMOTE_PROD_URL}/api/evidance/file/${encodeURIComponent(rawName)}`,
    ]);
    if (wasStreamed) return undefined;

    return res.status(404).json({ message: 'File evidence tidak ditemukan' });
  } catch (err) {
    console.error('[takehome/serveTakeHomeEvidence]', err.message);
    return res.status(500).json({ message: 'Gagal memuat evidence', error: err.message });
  }
};

/* ── Serve Task Evidence Photo (before/after home service) — alat uji lokal, jangan dideploy ── */
export const serveTaskEvidence = async (req, res) => {
  try {
    const rawName = path.basename(req.params.filename || '');
    if (!rawName) return res.status(400).json({ message: 'Nama file tidak valid' });

    const localCandidates = [
      path.join(TASK_EVIDENCE_BASE, rawName),
      path.resolve(__dirname, '../../../../cleanox-app/src/assets/worker-task-evidence', rawName),
      path.resolve('d:/Alora Group Indonesia/Alora Group Indonesia/cleanox-app/src/assets/worker-task-evidence', rawName),
    ];
    const existingPath = localCandidates.find((candidate) => fs.existsSync(candidate));
    if (existingPath) return res.sendFile(existingPath);

    const wasStreamed = await streamRemoteEvidence(res, [
      `${REMOTE_PROD_URL}/api/pos-transactions/task-evidence/${encodeURIComponent(rawName)}`,
    ]);
    if (wasStreamed) return undefined;

    return res.status(404).json({ message: 'File evidence tidak ditemukan' });
  } catch (err) {
    console.error('[takehome/serveTaskEvidence]', err.message);
    return res.status(500).json({ message: 'Gagal memuat evidence', error: err.message });
  }
};

/* ── Update Stage & Evidence (Company ID 1 & 3 Only) ─────── */
export const updateTakeHomeStage = async (req, res) => {
  const transactionId = Number(req.params.id);
  const stage = String(req.params.stage || '').trim().toLowerCase();
  const timestampInput = req.body?.timestamp;
  const workersInput = req.body?.workers;
  const itemId = Number(req.body?.item_id ?? NaN);
  const unitNo = Number(req.body?.unit_no ?? NaN);

  if (!transactionId) {
    return res.status(400).json({ message: 'ID transaksi tidak valid' });
  }
  if (!isValidStage(stage)) {
    return res.status(400).json({ message: `Stage ${stage} tidak valid` });
  }

  if (!(await unitExists(cleanoxPosPool, transactionId, itemId, unitNo))) {
    return res.status(400).json({ message: 'Item take-home tidak valid' });
  }

  // 1. If photo is uploaded, forward to cleanox-app API (no local disk write)
  if (req.file) {
    try {
      const prodSecret = process.env.CLEANOX_PROD_SECRET || 'supersecretcleanox!';
      const prodToken = jwt.sign(
        { id: req.user?.id || 1, username: req.user?.username || 'admin', role: req.user?.role || 'admin', isManagement: true, company_id: 1 },
        prodSecret,
        { expiresIn: '15m' }
      );

      const formData = new FormData();
      const fileBlob = new Blob([req.file.buffer], { type: req.file.mimetype || 'image/jpeg' });
      formData.append('item_id', String(itemId));
      formData.append('unit_no', String(unitNo));
      formData.append('photo', fileBlob, req.file.originalname || `${transactionId}_${stage}.jpg`);
      if (workersInput) {
        formData.append('workers', typeof workersInput === 'string' ? workersInput : JSON.stringify(workersInput));
      }
      if (timestampInput) {
        formData.append('timestamp', timestampInput);
      }

      const targetUrl = `${REMOTE_PROD_URL}/api/pos-transactions/${transactionId}/takehome-stages/${stage}/evidence`;
      const uploadResp = await fetch(targetUrl, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${prodToken}`,
        },
        body: formData,
      });

      if (!uploadResp.ok) {
        const errData = await uploadResp.json().catch(() => ({}));
        return res.status(uploadResp.status).json({
          message: errData.message || `Gagal mengunggah foto ke server cleanox-app (${uploadResp.status})`,
        });
      }

      // Update status in tr_transactions & tracking log if needed
      try {
        await markTransactionStarted(cleanoxPosPool, transactionId, stage);

        await cleanoxPosPool.query(
          `INSERT INTO tr_tracking (transaction_id, status, title, description, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, NOW())`,
          [
            transactionId,
            'In_Progress',
            `Take Home: ${TAKEHOME_STAGE_LABELS[stage]}`,
            `Pembaruan stage ${TAKEHOME_STAGE_LABELS[stage]} melalui Cleanox Main App`,
            req.user?.id || null,
          ]
        );
      } catch (trackErr) {
        // non-fatal
      }

      const [[updated]] = await cleanoxPosPool.query(
        `SELECT * FROM tr_takehome_progress WHERE transaction_id = ? AND transaction_item_id = ? AND unit_no = ?`,
        [transactionId, itemId, unitNo]
      );

      return res.json({
        message: `Stage ${TAKEHOME_STAGE_LABELS[stage]} berhasil diperbarui & foto tersimpan di server cleanox-app`,
        takehome_progress: updated,
      });
    } catch (apiErr) {
      console.error('[takehome/updateTakeHomeStage/apiForward]', apiErr.message);
      return res.status(500).json({
        message: 'Gagal menghubungkan ke server cleanox-app untuk upload foto',
        error: apiErr.message,
      });
    }
  }

  // 2. If no photo uploaded (update workers/timestamp/stage only), update DB directly without touching disk
  const connection = await cleanoxPosPool.getConnection();
  try {
    await connection.beginTransaction();

    // Verify transaction exists and is take_home
    const [[tx]] = await connection.query(
      `SELECT id, transaction_no, customer_name, service_mode, status
       FROM tr_transactions
       WHERE id = ? FOR UPDATE`,
      [transactionId]
    );

    if (!tx) {
      await connection.rollback();
      return res.status(404).json({ message: 'Transaksi tidak ditemukan' });
    }
    if (String(tx.service_mode) !== 'take_home') {
      await connection.rollback();
      return res.status(400).json({ message: 'Hanya transaksi Take Home yang memiliki stage ini' });
    }

    // Ensure tr_takehome_progress row exists
    await connection.query(
      `INSERT IGNORE INTO tr_takehome_progress (transaction_id, transaction_item_id, unit_no) VALUES (?, ?, ?)`,
      [transactionId, itemId, unitNo]
    );
    const [[progress]] = await connection.query(
      `SELECT * FROM tr_takehome_progress
       WHERE transaction_id = ? AND transaction_item_id = ? AND unit_no = ? FOR UPDATE`,
      [transactionId, itemId, unitNo]
    );

    // Validate sequential stage progression
    const stageIdx = TAKEHOME_STAGE_ORDER.indexOf(stage);
    for (let i = 0; i < stageIdx; i += 1) {
      const prev = TAKEHOME_STAGE_ORDER[i];
      const prevCols = stageColumns(prev);
      if (!progress[prevCols.at]) {
        await connection.rollback();
        return res.status(400).json({
          message: `Lengkapi stage ${TAKEHOME_STAGE_LABELS[prev]} terlebih dahulu`,
        });
      }
    }

    const cols = stageColumns(stage);
    const savedFile = progress[cols.file] || null;
    const savedPath = progress[cols.path] || null;

    // Parse workers
    const currentWorker = {
      employee_id: req.user?.id || null,
      employee_name: req.user?.name || req.user?.username || 'Admin',
    };
    const incomingWorkers = parseWorkersBody(workersInput, null);
    const existingWorkers = parseWorkersJson(progress[cols.by]);
    const workers =
      incomingWorkers.length > 0
        ? incomingWorkers
        : existingWorkers.length > 0
          ? existingWorkers
          : [currentWorker];

    const atValue = formatMysqlDateTime(timestampInput || progress[cols.at] || new Date());

    // Update tr_takehome_progress
    await connection.query(
      `UPDATE tr_takehome_progress
       SET ${cols.file} = ?,
           ${cols.path} = ?,
           ${cols.by} = ?,
           ${cols.at} = ?,
           status = ?,
           updated_at = NOW()
       WHERE id = ?`,
      [savedFile, savedPath, JSON.stringify(workers), atValue, stage, progress.id]
    );

    await markTransactionStarted(connection, transactionId, stage);

    // Create tracking log entry in tr_tracking if table exists
    try {
      await connection.query(
        `INSERT INTO tr_tracking (transaction_id, status, title, description, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, NOW())`,
        [
          transactionId,
          'In_Progress',
          `Take Home: ${TAKEHOME_STAGE_LABELS[stage]}`,
          `Pembaruan stage ${TAKEHOME_STAGE_LABELS[stage]} melalui Cleanox Main App`,
          req.user?.id || null,
        ]
      );
    } catch (trackErr) {
      // non-fatal
    }

    await connection.commit();

    // Fetch updated progress
    const [[updated]] = await cleanoxPosPool.query(
      `SELECT * FROM tr_takehome_progress WHERE id = ?`,
      [progress.id]
    );

    return res.json({
      message: `Stage ${TAKEHOME_STAGE_LABELS[stage]} berhasil diperbarui`,
      takehome_progress: updated,
    });
  } catch (err) {
    await connection.rollback();
    console.error('[takehome/updateTakeHomeStage]', err.message);
    return res.status(500).json({ message: 'Gagal memperbarui stage Take Home', error: err.message });
  } finally {
    connection.release();
  }
};

/* ── Clear Stage and Subsequent Stages ──────────────────── */
export const clearTakeHomeStage = async (req, res) => {
  const connection = await cleanoxPosPool.getConnection();
  try {
    const transactionId = Number(req.params.id);
    const stage = String(req.params.stage || '').trim().toLowerCase();

    if (!transactionId) {
      return res.status(400).json({ message: 'ID transaksi tidak valid' });
    }
    if (!isValidStage(stage)) {
      return res.status(400).json({ message: `Stage ${stage} tidak valid` });
    }

    await connection.beginTransaction();

    const [[progress]] = await connection.query(
      `SELECT * FROM tr_takehome_progress
       WHERE transaction_id = ? AND transaction_item_id = ? AND unit_no = ? FOR UPDATE`,
      [transactionId, Number(req.body?.item_id) || 0, Number(req.body?.unit_no) || 0]
    );
    if (!progress) {
      await connection.rollback();
      return res.status(404).json({ message: 'Progress take home belum ada' });
    }

    const startIdx = TAKEHOME_STAGE_ORDER.indexOf(stage);
    const clearStages = TAKEHOME_STAGE_ORDER.slice(startIdx);

    const setClauses = [];
    const setParams = [];

    for (const stg of clearStages) {
      const cols = stageColumns(stg);
      setClauses.push(`${cols.file} = NULL`, `${cols.path} = NULL`, `${cols.by} = NULL`, `${cols.at} = NULL`);
    }

    const prevStage = startIdx > 0 ? TAKEHOME_STAGE_ORDER[startIdx - 1] : null;
    setClauses.push('status = ?', 'updated_at = NOW()');
    setParams.push(prevStage, progress.id);

    await connection.query(
      `UPDATE tr_takehome_progress
       SET ${setClauses.join(', ')}
       WHERE id = ?`,
      setParams
    );

    await connection.commit();

    const [[updated]] = await cleanoxPosPool.query(
      `SELECT * FROM tr_takehome_progress WHERE id = ?`,
      [progress.id]
    );

    return res.json({
      message: `Stage ${TAKEHOME_STAGE_LABELS[stage]} dan tahapan setelahnya telah di-reset`,
      takehome_progress: updated,
    });
  } catch (err) {
    await connection.rollback();
    console.error('[takehome/clearTakeHomeStage]', err.message);
    return res.status(500).json({ message: 'Gagal mereset stage', error: err.message });
  } finally {
    connection.release();
  }
};
