import fs from 'fs';
import path from 'path';
import multer from 'multer';
import { fileURLToPath } from 'url';
import cleanoxPool, { aloraPool } from '../../shared/db/cleanox.js';
import { createPosTracking } from '../../shared/utils/posTracking.js';
import {
  formatServiceDateKey,
  getBusyEmployeeIdsOnServiceDate,
  todayDateStringJakarta,
} from '../../shared/utils/posWorkerBusy.js';
import {
  eachDateKeyInclusive,
  formatAgendaTime,
  resolveAgendaCompletion,
  toDateKey,
} from '../../shared/utils/agendaHelpers.js';
import { syncTransactionStatusFromAssignments } from '../../shared/utils/posTransactionStatusSync.js';
import {
  cascadePeersToDone,
  cascadePeersToOnProgress,
} from '../../shared/utils/posAssignmentProgressShare.js';
import { finalizeGeneralCleaningPricing } from '../../shared/utils/posGeneralCleaningBilling.js';
import {
  TAKEHOME_STAGE_LABELS,
  getNextTakehomeStage,
  isValidTakehomeStage,
  mergeWorkers,
  stageColumns,
} from '../../shared/utils/posTakehomeStages.js';
import {
  areAllUnitsComplete,
  ensureTakehomeUnit,
  loadTakehomeUnits,
  loadTakehomeUnitsByTransactionIds,
  mapTakehomeUnitsDto,
} from '../../shared/utils/posTakehomeUnits.js';
import {
  deriveTakehomeMobileStatus,
  ensureTakehomeParticipation,
  hasTakehomeStarted,
  isTakeHomeServiceMode,
} from '../../shared/utils/posTakehomeParticipation.js';
import {
  csatLabelFromScore,
  joinSurveyList,
  normalizeFeedbackText,
  normalizeLayananList,
  normalizeTagsList,
  npsCategoryFromScore,
} from '../../shared/utils/satisfactionSurveyFields.js';
import { upsertCleanoxSatisfactionByNota } from '../../shared/utils/upsertCleanoxSatisfaction.js';
import {
  loadSharedBeforeAfterPhotos,
  loadSharedEvidenceByTransactionIds,
  loadSharedPhotosGrouped,
  loadItemWorkNotesByTransactionId,
  loadSharedSurvey,
  loadSharedArrival,
  resolveSurveyState,
  evaluateItemEvidenceCompletion,
  MAX_PHOTOS_PER_KIND_PER_ITEM,
} from '../../shared/utils/posSharedTaskEvidence.js';
import { ADMIN_ARRIVAL_LOCATION, hasArrivalProof } from '../../shared/utils/posArrivalProof.js';
import { parseAdminWorkTime, parseWorkDateTime } from '../../shared/utils/posAdminWorkTime.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const STORAGE_BASE = process.env.UPLOAD_BASE_DIR
  ? path.resolve(process.env.UPLOAD_BASE_DIR)
  : path.resolve(__dirname, '../../../src/assets');
const TASK_EVIDENCE_BASE = path.join(STORAGE_BASE, 'worker-task-evidence');
const CUSTOMER_PHOTO_BASE = path.join(STORAGE_BASE, 'transaction-customer-photos');
const TAKEHOME_EVIDENCE_BASE = path.join(STORAGE_BASE, 'worker-takehome-evidence');

if (!fs.existsSync(TASK_EVIDENCE_BASE)) fs.mkdirSync(TASK_EVIDENCE_BASE, { recursive: true });
if (!fs.existsSync(CUSTOMER_PHOTO_BASE)) fs.mkdirSync(CUSTOMER_PHOTO_BASE, { recursive: true });
if (!fs.existsSync(TAKEHOME_EVIDENCE_BASE)) fs.mkdirSync(TAKEHOME_EVIDENCE_BASE, { recursive: true });

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (/^image\//.test(file.mimetype)) return cb(null, true);
    cb(new Error('File evidence task harus berupa gambar'));
  },
});

export const taskEvidenceUploadMiddleware = upload.fields([
  { name: 'arrival_photo', maxCount: 1 },
  { name: 'before_photo', maxCount: 1 },
  { name: 'after_photo', maxCount: 1 },
  { name: 'takehome_photo', maxCount: 1 },
]);

export const handleEvidenceUpload = (req, res, next) => {
  taskEvidenceUploadMiddleware(req, res, (err) => {
    if (err) {
      const message = err.code === 'LIMIT_FILE_SIZE'
        ? 'Ukuran foto evidence melebihi 5 MB'
        : err.message || 'Upload evidence gagal';
      return res.status(400).json({ message });
    }
    next();
  });
};

const takehomePhotoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (/^image\//.test(file.mimetype)) return cb(null, true);
    cb(new Error('File evidence take-home harus berupa gambar'));
  },
});

export const takehomeStageUploadMiddleware = takehomePhotoUpload.single('photo');

const VALID_LIST_STATUSES = ['Assigned', 'In_Schedule', 'On_Progress', 'Done', 'Rejected'];

function sanitizeName(value) {
  return String(value || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 80);
}

async function saveTaskEvidencePhoto(
  employeeId,
  assignmentId,
  kind,
  file,
  { transactionItemId = null, uniqueSuffix = Date.now() } = {}
) {
  const employeeSlug = sanitizeName(employeeId);
  const assignmentSlug = sanitizeName(assignmentId);
  const itemSlug = transactionItemId ? `item_${sanitizeName(transactionItemId)}` : 'general';
  const kindSlug = sanitizeName(kind);
  const fileName = `${employeeSlug}_${assignmentSlug}_${itemSlug}_${kindSlug}_${uniqueSuffix}.jpg`;
  const filePath = path.join(TASK_EVIDENCE_BASE, fileName);
  fs.writeFileSync(filePath, file.buffer);
  return {
    file: fileName,
    path: `/mobile-tasks/file/${fileName}`,
  };
}

async function listAssignmentPhotos(assignmentIds) {
  const ids = [...new Set((assignmentIds || []).map((id) => Number(id)).filter(Boolean))];
  if (ids.length === 0) return new Map();

  const [rows] = await cleanoxPool.query(
    `SELECT id, assignment_id, transaction_item_id, kind, photo_file, photo_path, sort_order, created_at
     FROM tr_worker_assignment_photos
     WHERE assignment_id IN (?)
     ORDER BY sort_order ASC, id ASC`,
    [ids]
  );

  const map = new Map();
  for (const row of rows) {
    const key = Number(row.assignment_id);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  }
  return map;
}

async function listCustomerPhotosByTransactionIds(transactionIds) {
  const ids = [...new Set((transactionIds || []).map((id) => Number(id)).filter(Boolean))];
  if (ids.length === 0) return new Map();

  const [rows] = await cleanoxPool.query(
    `SELECT id, transaction_id, photo_file, photo_path, sort_order, created_at
     FROM tr_transaction_customer_photos
     WHERE transaction_id IN (?)
     ORDER BY sort_order ASC, id ASC`,
    [ids]
  );

  const map = new Map();
  for (const row of rows) {
    const key = Number(row.transaction_id);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push({
      id: row.id,
      photo_path: `/mobile-tasks/customer-photo/${path.basename(row.photo_file || '')}`,
      created_at: row.created_at,
    });
  }
  return map;
}

function splitPhotosByKind(photos = []) {
  const before = [];
  const after = [];
  for (const photo of photos) {
    const item = {
      id: photo.id,
      photo_path: photo.photo_path,
      created_at: photo.created_at,
      transaction_item_id: photo.transaction_item_id ?? null,
      assignment_id: photo.assignment_id ?? null,
    };
    if (photo.kind === 'before') before.push(item);
    if (photo.kind === 'after') after.push(item);
  }
  return { before, after };
}

function mapPhotoDto(photo, { mobilePath = true } = {}) {
  const path = mobilePath ? photo.photo_path : photo.photo_path;
  return {
    id: photo.id,
    assignment_id: photo.assignment_id ?? null,
    transaction_item_id: photo.transaction_item_id ?? null,
    photo_path: path,
    created_at: photo.created_at,
  };
}

function mapGroupedPhotosToMobile(grouped) {
  const generalBefore = (grouped?.general?.before || []).map((photo) => mapPhotoDto(photo));
  const generalAfter = (grouped?.general?.after || []).map((photo) => mapPhotoDto(photo));
  return { generalBefore, generalAfter };
}

function mapItemEvidenceDto(item, grouped, workNotesMap = new Map()) {
  const itemId = Number(item.id);
  const bucket = grouped?.byItem?.get(itemId) || { before: [], after: [] };
  const before = bucket.before.map((photo) => mapPhotoDto(photo));
  const after = bucket.after.map((photo) => mapPhotoDto(photo));
  const noteRow = workNotesMap.get(itemId) || null;
  return {
    before_photos: before,
    after_photos: after,
    before_count: before.length,
    after_count: after.length,
    has_before: before.length >= 1,
    has_after: after.length >= 1,
    work_note: noteRow?.work_note || null,
    work_note_updated_at: noteRow?.updated_at || null,
    work_note_updated_by_employee_id: noteRow?.updated_by_employee_id ?? null,
  };
}

async function assertTransactionItemOwned(transactionId, transactionItemId, connection = cleanoxPool) {
  const itemId = Number(transactionItemId);
  const txId = Number(transactionId);
  if (!itemId) return null;
  const [[row]] = await connection.query(
    `SELECT id, transaction_id FROM tr_transaction_items WHERE id = ? AND transaction_id = ? LIMIT 1`,
    [itemId, txId]
  );
  return row || null;
}

async function countItemPhotos(connection, transactionId, transactionItemId, kind) {
  const grouped = await loadSharedPhotosGrouped(connection, transactionId);
  const bucket = grouped.byItem.get(Number(transactionItemId)) || { before: [], after: [] };
  if (kind === 'before') return bucket.before.length;
  if (kind === 'after') return bucket.after.length;
  return 0;
}

async function buildItemEvidenceContext(connection, transactionId, items = []) {
  const grouped = await loadSharedPhotosGrouped(connection, transactionId);
  const workNotesMap = await loadItemWorkNotesByTransactionId(connection, transactionId);
  const itemCompletion = evaluateItemEvidenceCompletion(items, grouped.byItem);
  const { generalBefore, generalAfter } = mapGroupedPhotosToMobile(grouped);
  const itemsEvidence = (items || []).map((item) => ({
    transaction_item_id: Number(item.id),
    service_name: item.service_name || null,
    qty: item.qty,
    unit_label: item.unit_label || null,
    category_name: item.category_name || null,
    evidence: mapItemEvidenceDto(item, grouped, workNotesMap),
  }));

  return {
    grouped,
    workNotesMap,
    itemCompletion,
    generalBefore,
    generalAfter,
    itemsEvidence,
  };
}

function enrichItemsWithEvidence(items = [], itemEvidenceContext = null) {
  if (!itemEvidenceContext) {
    return (items || []).map((item) => ({
      ...item,
      evidence: {
        before_photos: [],
        after_photos: [],
        before_count: 0,
        after_count: 0,
        has_before: false,
        has_after: false,
        work_note: null,
        work_note_updated_at: null,
        work_note_updated_by_employee_id: null,
      },
    }));
  }

  const evidenceByItemId = new Map(
    (itemEvidenceContext.itemsEvidence || []).map((row) => [Number(row.transaction_item_id), row.evidence])
  );

  return (items || []).map((item) => ({
    ...item,
    evidence: evidenceByItemId.get(Number(item.id)) || mapItemEvidenceDto(item, itemEvidenceContext.grouped, itemEvidenceContext.workNotesMap),
  }));
}

async function getBusyEmployeeIdsOnDate(connection, serviceDateTime, excludeTransactionId = null) {
  return getBusyEmployeeIdsOnServiceDate(connection, serviceDateTime, { excludeTransactionId });
}

async function getAssignmentOwnedByUser(assignmentId, employeeId) {
  const [[row]] = await cleanoxPool.query(
    `SELECT
      a.*,
      t.transaction_no,
      t.customer_name,
      t.customer_phone,
      t.customer_address,
      t.service_date,
      t.total_people,
      t.status AS transaction_status,
      t.notes AS transaction_notes,
      t.service_mode,
      t.billing_hours,
      t.customer_bundle_id,
      t.pricing_finalized_at
     FROM tr_worker_assignments a
     INNER JOIN tr_transactions t ON t.id = a.transaction_id
     WHERE a.id = ? AND a.employee_id = ?
       AND COALESCE(t.is_history_entry, 0) = 0`,
    [assignmentId, employeeId]
  );
  return row || null;
}

function resolveBundleTimerSeconds(row) {
  const hours = Number(row?.billing_hours);
  const hasBundle = Boolean(Number(row?.customer_bundle_id));
  if (!hasBundle || !Number.isFinite(hours) || hours <= 0) return null;
  return Math.round(hours * 3600);
}

function toMobileTakehomePhotoPath(photoFile) {
  if (!photoFile) return null;
  return `/mobile-tasks/takehome-file/${path.basename(String(photoFile))}`;
}

async function saveTakehomeStagePhoto(transactionId, stage, unit, file) {
  const fileName = `${transactionId}_${stage}_${unit.transaction_item_id}-${unit.unit_no}_${Date.now()}.jpg`;
  const filePath = path.join(TAKEHOME_EVIDENCE_BASE, fileName);
  fs.writeFileSync(filePath, file.buffer);
  return {
    file: fileName,
    path: toMobileTakehomePhotoPath(fileName),
  };
}

/** Simpan foto satu tahap untuk satu unit. Mengembalikan { error } bila unit/urutan tidak sah. */
async function saveTakehomeUnitStage(connection, { transactionId, stage, body, file, employeeId, employeeName }) {
  const unit = await ensureTakehomeUnit(connection, transactionId, body);
  if (!unit) return { error: 'Item take-home tidak valid' };

  const nextStage = getNextTakehomeStage(unit.progress);
  if (nextStage !== stage) {
    return {
      error: nextStage
        ? `Stage berikutnya adalah ${TAKEHOME_STAGE_LABELS[nextStage]}`
        : 'Semua stage take-home sudah lengkap',
    };
  }

  const cols = stageColumns(stage);
  const saved = await saveTakehomeStagePhoto(transactionId, stage, unit, file);
  const merged = mergeWorkers(unit.progress[cols.by], [
    { employee_id: Number(employeeId), employee_name: employeeName },
  ]);

  await connection.query(
    `UPDATE tr_takehome_progress
     SET ${cols.by} = ?,
         ${cols.at} = NOW(),
         ${cols.file} = ?,
         ${cols.path} = ?,
         status = ?,
         updated_at = NOW()
     WHERE id = ?`,
    [JSON.stringify(merged), saved.file, saved.path, stage, unit.progress.id]
  );
  return { unit };
}

function parseSurveyAnswers(value) {
  if (!value) return null;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function mapEvidence(row, photos = [], takehomeUnits = [], shared = null, itemEvidenceContext = null) {
  const serviceMode = String(row.service_mode || 'home_service');
  const isHome = serviceMode !== 'take_home';
  const ownSplit = splitPhotosByKind(photos);

  const sharedBefore = (shared?.before || []).map((photo) => mapPhotoDto(photo));
  const sharedAfter = (shared?.after || []).map((photo) => mapPhotoDto(photo));

  const generalBefore = itemEvidenceContext?.generalBefore || shared?.grouped?.general?.before?.map((p) => mapPhotoDto(p)) || [];
  const generalAfter = itemEvidenceContext?.generalAfter || shared?.grouped?.general?.after?.map((p) => mapPhotoDto(p)) || [];
  const itemsEvidence = itemEvidenceContext?.itemsEvidence || [];
  const itemCompletion =
    itemEvidenceContext?.itemCompletion ||
    shared?.itemCompletion ||
    evaluateItemEvidenceCompletion(shared?.items || [], shared?.grouped?.byItem || new Map());

  const before = isHome ? sharedBefore : ownSplit.before;
  const after = isHome ? sharedAfter : ownSplit.after;

  const hasBefore = isHome
    ? itemCompletion.all_items_complete
    : before.length >= 1 || Boolean(row.before_photo_path);
  const hasAfter = isHome
    ? itemCompletion.all_items_complete
    : after.length >= 1 || Boolean(row.after_photo_path);

  const ownSurvey = resolveSurveyState({
    survey_rating: row.survey_rating,
    survey_note: row.survey_note,
    survey_answers: row.survey_answers,
    survey_at: row.survey_at,
    assignment_id: row.id,
  });
  const sharedSurvey = shared?.survey || null;
  const survey = sharedSurvey?.hasSurvey ? sharedSurvey : ownSurvey;
  const hasSurvey = Boolean(survey.hasSurvey);

  const sharedArrival = shared?.arrival || null;
  const ownHasArrival = hasArrivalProof(row);
  const hasArrival = Boolean(sharedArrival?.hasArrival || ownHasArrival);
  const arrivalPhotoPath =
    row.arrival_photo_path || sharedArrival?.photo_path || null;
  const arrivalLatitude =
    row.arrival_latitude != null
      ? Number(row.arrival_latitude)
      : sharedArrival?.latitude != null
        ? Number(sharedArrival.latitude)
        : null;
  const arrivalLongitude =
    row.arrival_longitude != null
      ? Number(row.arrival_longitude)
      : sharedArrival?.longitude != null
        ? Number(sharedArrival.longitude)
        : null;
  const arrivalLocationName =
    row.arrival_location_name || sharedArrival?.location_name || null;
  const arrivalAt = row.arrival_at || sharedArrival?.at || null;

  const takehomeUnitsDto =
    serviceMode === 'take_home'
      ? mapTakehomeUnitsDto(takehomeUnits || [], { photoPathBuilder: toMobileTakehomePhotoPath })
      : [];
  const hasTakehomeComplete =
    serviceMode === 'take_home' ? areAllUnitsComplete(takehomeUnits || []) : false;

  const canComplete =
    serviceMode === 'take_home'
      ? hasTakehomeComplete && hasSurvey
      : hasArrival && itemCompletion.all_items_complete && hasSurvey;

  return {
    arrival_photo_path: arrivalPhotoPath,
    arrival_latitude: arrivalLatitude,
    arrival_longitude: arrivalLongitude,
    arrival_location_name: arrivalLocationName,
    arrival_at: arrivalAt,
    before_photos: before,
    after_photos: after,
    general_before_photos: isHome ? generalBefore : [],
    general_after_photos: isHome ? generalAfter : [],
    items_evidence: isHome ? itemsEvidence : [],
    all_items_complete: isHome ? itemCompletion.all_items_complete : false,
    items_completion: isHome
      ? {
          total_items: itemCompletion.total_items,
          completed_items: itemCompletion.completed_items,
        }
      : null,
    before_photo_path: before[0]?.photo_path || row.before_photo_path || null,
    before_photo_at: before[0]?.created_at || row.before_photo_at || null,
    after_photo_path: after[0]?.photo_path || row.after_photo_path || null,
    after_photo_at: after[0]?.created_at || row.after_photo_at || null,
    before_count: before.length || (!isHome && row.before_photo_path ? 1 : 0),
    after_count: after.length || (!isHome && row.after_photo_path ? 1 : 0),
    survey_rating: survey.rating,
    survey_note: survey.note,
    survey_answers: survey.answers,
    survey_at: survey.at,
    survey_source: survey.source || null,
    shared_evidence: true,
    has_arrival: hasArrival,
    has_before: hasBefore,
    has_after: hasAfter,
    has_survey: hasSurvey,
    has_takehome_complete: hasTakehomeComplete,
    can_complete: canComplete,
    takehome_units: takehomeUnitsDto,
  };
}

function mapTaskRow(
  row,
  photos = [],
  customerPhotos = [],
  takehomeUnits = [],
  serviceLabel = null,
  shared = null,
  itemEvidenceContext = null,
  options = {}
) {
  const evidence = mapEvidence(row, photos, takehomeUnits, shared, itemEvidenceContext);
  const status = options.statusOverride || row.assignment_status;
  return {
    assignment_id: row.id != null ? row.id : null,
    assignment_status: status,
    assigned_at: row.assigned_at || null,
    responded_at: row.responded_at || null,
    started_at: row.started_at || null,
    completed_at: row.completed_at || null,
    assignment_note: row.assignment_note || null,
    recommended_employee_id: row.recommended_employee_id || null,
    recommended_employee_name: row.recommended_employee_name || null,
    service_mode: row.service_mode || 'home_service',
    service_label: serviceLabel || null,
    task_kind: options.taskKind || (isTakeHomeServiceMode(row.service_mode) ? 'take_home' : 'pos'),
    can_ambil: Boolean(options.canAmbil),
    evidence,
    takehome_units: evidence.takehome_units,
    customer_photos: customerPhotos,
    bundle_timer_seconds: resolveBundleTimerSeconds(row),
    transaction: {
      id: row.transaction_id,
      transaction_no: row.transaction_no,
      customer_name: row.customer_name,
      customer_phone: row.customer_phone,
      customer_address: row.customer_address,
      service_date: row.service_date,
      total_people: row.total_people,
      status: row.transaction_status,
      notes: row.transaction_notes,
      service_mode: row.service_mode || 'home_service',
      service_label: serviceLabel || null,
      billing_hours: row.billing_hours == null ? null : Number(row.billing_hours),
      customer_bundle_id:
        row.customer_bundle_id == null ? null : Number(row.customer_bundle_id),
    },
  };
}

async function buildSharedContextForRow(row, sharedMap = null) {
  const txId = Number(row.transaction_id);
  if (sharedMap?.has(txId)) return sharedMap.get(txId);
  const batch = await loadSharedEvidenceByTransactionIds(cleanoxPool, [txId]);
  return (
    batch.get(txId) || {
      before: [],
      after: [],
      survey: {
        hasSurvey: false,
        source: null,
        rating: null,
        answers: null,
        note: null,
        at: null,
        fromAssignmentId: null,
      },
      arrival: {
        hasArrival: false,
        photo_path: null,
        latitude: null,
        longitude: null,
        location_name: null,
        at: null,
        fromAssignmentId: null,
      },
      hasArrival: false,
    }
  );
}

async function buildServiceLabelMap(transactionIds = []) {
  const ids = [...new Set((transactionIds || []).map(Number).filter(Boolean))];
  const map = new Map();
  if (ids.length === 0) return map;

  const [itemRows] = await cleanoxPool.query(
    `SELECT i.transaction_id, s.name AS service_name
     FROM tr_transaction_items i
     INNER JOIN mst_services s ON s.id = i.service_id
     WHERE i.transaction_id IN (?)
     ORDER BY i.transaction_id ASC, i.id ASC`,
    [ids]
  );

  for (const row of itemRows || []) {
    const txId = Number(row.transaction_id);
    if (!map.has(txId)) map.set(txId, []);
    const name = String(row.service_name || '').trim();
    if (name) map.get(txId).push(name);
  }

  const labelMap = new Map();
  for (const [txId, names] of map.entries()) {
    const unique = [...new Set(names)];
    labelMap.set(txId, unique.join(' · ') || null);
  }
  return labelMap;
}

export const serveTaskEvidenceFile = (req, res) => {
  const safeFileName = path.basename(req.params.filename);
  const fullPath = path.join(TASK_EVIDENCE_BASE, safeFileName);

  if (!fs.existsSync(fullPath)) {
    return res.status(404).json({ message: 'File evidence task tidak ditemukan' });
  }

  return res.sendFile(fullPath);
};

export const serveMobileCustomerPhoto = (req, res) => {
  const safeFileName = path.basename(req.params.filename || '');
  const fullPath = path.join(CUSTOMER_PHOTO_BASE, safeFileName);

  if (!safeFileName || !fs.existsSync(fullPath)) {
    return res.status(404).json({ message: 'File referensi customer tidak ditemukan' });
  }

  return res.sendFile(fullPath);
};

export const serveMobileTakehomeEvidenceFile = (req, res) => {
  const safeFileName = path.basename(req.params.filename || '');
  const fullPath = path.join(TAKEHOME_EVIDENCE_BASE, safeFileName);
  if (!safeFileName || !fs.existsSync(fullPath)) {
    return res.status(404).json({ message: 'File evidence take-home tidak ditemukan' });
  }
  return res.sendFile(fullPath);
};

export const listMyTasks = async (req, res) => {
  const employeeId = req.user?.id;
  const statusFilter = String(req.query.status || 'Assigned');
  const onDateRaw = req.query.on_date != null ? String(req.query.on_date).trim() : '';

  try {
    if (statusFilter !== 'all' && !VALID_LIST_STATUSES.includes(statusFilter)) {
      return res.status(400).json({ message: 'Filter status tidak valid' });
    }

    let onDate = null;
    if (onDateRaw) {
      if (onDateRaw.toLowerCase() === 'today') {
        onDate = todayDateStringJakarta();
      } else if (/^\d{4}-\d{2}-\d{2}$/.test(onDateRaw)) {
        onDate = onDateRaw;
      } else {
        return res.status(400).json({ message: 'Parameter on_date tidak valid' });
      }
    }

    // Home-service (and other non-take-home) assignments owned by this worker.
    const homeParams = [employeeId];
    let homeStatusSql = '';
    let homeDateSql = '';
    if (statusFilter !== 'all') {
      homeStatusSql = ' AND a.assignment_status = ?';
      homeParams.push(statusFilter);
    } else {
      homeStatusSql = " AND a.assignment_status <> 'Cancelled'";
    }
    if (onDate) {
      homeDateSql = ' AND DATE(t.service_date) = ?';
      homeParams.push(onDate);
    }

    const [homeRows] = await cleanoxPool.query(
      `SELECT
        a.*,
        t.transaction_no,
        t.customer_name,
        t.customer_phone,
        t.customer_address,
        t.service_date,
        t.total_people,
        t.status AS transaction_status,
        t.notes AS transaction_notes,
        t.service_mode,
        t.billing_hours,
        t.customer_bundle_id,
        t.pricing_finalized_at
       FROM tr_worker_assignments a
       INNER JOIN tr_transactions t ON t.id = a.transaction_id
       WHERE a.employee_id = ?
       AND COALESCE(t.is_history_entry, 0) = 0
       AND COALESCE(t.service_mode, 'home_service') <> 'take_home'
       ${homeStatusSql}
       ${homeDateSql}
       ORDER BY t.service_date ASC, a.id DESC`,
      homeParams
    );

    // Shared take-home pool (visible to all mobile workers).
    const takehomeParams = [];
    let takehomeDateSql = '';
    if (onDate) {
      takehomeDateSql = ' AND DATE(t.service_date) = ?';
      takehomeParams.push(onDate);
    }

    const [takehomeTxRows] =
      statusFilter === 'Assigned' || statusFilter === 'Rejected'
        ? [[]]
        : await cleanoxPool.query(
            `SELECT
              t.id AS transaction_id,
              t.transaction_no,
              t.customer_name,
              t.customer_phone,
              t.customer_address,
              t.service_date,
              t.total_people,
              t.status AS transaction_status,
              t.notes AS transaction_notes,
              t.service_mode
             FROM tr_transactions t
             WHERE t.service_mode = 'take_home'
               AND COALESCE(t.is_history_entry, 0) = 0
               AND t.status <> 'Cancelled'
               ${takehomeDateSql}
             ORDER BY t.service_date ASC, t.id DESC`,
            takehomeParams
          );

    const takehomeTxIds = takehomeTxRows.map((r) => Number(r.transaction_id)).filter(Boolean);
    const takehomeAssignmentsByTx = new Map();
    const takehomeMap = new Map();

    if (takehomeTxIds.length > 0) {
      const [assignmentRows] = await cleanoxPool.query(
        `SELECT * FROM tr_worker_assignments WHERE transaction_id IN (?)`,
        [takehomeTxIds]
      );
      for (const row of assignmentRows || []) {
        const txId = Number(row.transaction_id);
        if (!takehomeAssignmentsByTx.has(txId)) takehomeAssignmentsByTx.set(txId, []);
        takehomeAssignmentsByTx.get(txId).push(row);
      }

      const unitsByTransaction = await loadTakehomeUnitsByTransactionIds(cleanoxPool, takehomeTxIds);
      for (const [txId, units] of unitsByTransaction) takehomeMap.set(txId, units);
    }

    const sharedMap = await loadSharedEvidenceByTransactionIds(cleanoxPool, [
      ...homeRows.map((row) => row.transaction_id),
      ...takehomeTxIds,
    ]);

    const takehomePoolTasks = [];
    for (const tx of takehomeTxRows) {
      const txId = Number(tx.transaction_id);
      const assignments = takehomeAssignmentsByTx.get(txId) || [];
      const units = takehomeMap.get(txId) || [];
      const shared = sharedMap.get(txId) || null;
      const hasSurvey = Boolean(shared?.survey?.hasSurvey);
      const derived = deriveTakehomeMobileStatus({
        transaction: tx,
        assignments,
        units,
        hasSurvey,
      });
      if (derived === 'Cancelled') continue;
      if (statusFilter !== 'all' && derived !== statusFilter) continue;

      const mine = assignments.find((a) => Number(a.employee_id) === Number(employeeId)) || null;
      const started = hasTakehomeStarted({
        transaction: tx,
        assignments,
        units,
      });

      const syntheticRow = {
        id: mine?.id ?? null,
        assignment_status: derived,
        assigned_at: mine?.assigned_at || null,
        responded_at: mine?.responded_at || null,
        started_at: mine?.started_at || null,
        completed_at: mine?.completed_at || null,
        assignment_note: mine?.assignment_note || null,
        recommended_employee_id: mine?.recommended_employee_id || null,
        recommended_employee_name: mine?.recommended_employee_name || null,
        employee_id: employeeId,
        employee_name: mine?.employee_name || req.user?.name || null,
        survey_rating: mine?.survey_rating ?? null,
        survey_note: mine?.survey_note ?? null,
        survey_answers: mine?.survey_answers ?? null,
        survey_at: mine?.survey_at ?? null,
        before_photo_path: mine?.before_photo_path ?? null,
        after_photo_path: mine?.after_photo_path ?? null,
        before_photo_at: mine?.before_photo_at ?? null,
        after_photo_at: mine?.after_photo_at ?? null,
        arrival_photo_path: null,
        arrival_latitude: null,
        arrival_longitude: null,
        arrival_location_name: null,
        arrival_at: null,
        transaction_id: txId,
        transaction_no: tx.transaction_no,
        customer_name: tx.customer_name,
        customer_phone: tx.customer_phone,
        customer_address: tx.customer_address,
        service_date: tx.service_date,
        total_people: tx.total_people,
        transaction_status: tx.transaction_status,
        transaction_notes: tx.transaction_notes,
        service_mode: 'take_home',
      };

      takehomePoolTasks.push({
        row: syntheticRow,
        units,
        shared,
        derived,
        canAmbil: derived === 'In_Schedule' && !started,
      });
    }

    const allAssignmentIds = [
      ...homeRows.map((row) => row.id),
      ...takehomePoolTasks.map((item) => item.row.id).filter(Boolean),
    ];
    const photosMap = await listAssignmentPhotos(allAssignmentIds);
    const allTxIds = [
      ...homeRows.map((row) => row.transaction_id),
      ...takehomeTxIds,
    ];
    const customerPhotosMap = await listCustomerPhotosByTransactionIds(allTxIds);
    const serviceLabelMap = await buildServiceLabelMap(allTxIds);

    const homeTasks = homeRows.map((row) => {
      const txId = Number(row.transaction_id);
      const shared = sharedMap.get(txId) || null;
      const itemEvidenceContext = shared
        ? {
            grouped: shared.grouped,
            workNotesMap: new Map(),
            itemCompletion: shared.itemCompletion,
            generalBefore: (shared.grouped?.general?.before || []).map((p) => mapPhotoDto(p)),
            generalAfter: (shared.grouped?.general?.after || []).map((p) => mapPhotoDto(p)),
            itemsEvidence: (shared.items || []).map((item) => ({
              transaction_item_id: Number(item.id),
              service_name: item.service_name || null,
              qty: item.qty,
              unit_label: item.unit_label || null,
              category_name: item.category_name || null,
              evidence: mapItemEvidenceDto(item, shared.grouped, new Map()),
            })),
          }
        : null;
      return mapTaskRow(
        row,
        photosMap.get(Number(row.id)) || [],
        customerPhotosMap.get(txId) || [],
        null,
        serviceLabelMap.get(txId) || null,
        shared,
        itemEvidenceContext
      );
    });

    const takehomeTasks = takehomePoolTasks.map(({ row, units, shared, derived, canAmbil }) =>
      mapTaskRow(
        row,
        row.id ? photosMap.get(Number(row.id)) || [] : [],
        customerPhotosMap.get(Number(row.transaction_id)) || [],
        units,
        serviceLabelMap.get(Number(row.transaction_id)) || null,
        shared,
        null,
        {
          statusOverride: derived,
          canAmbil,
          taskKind: 'take_home',
        }
      )
    );

    const tasks = [...homeTasks, ...takehomeTasks].sort((a, b) => {
      const da = new Date(a.transaction?.service_date || 0).getTime();
      const db = new Date(b.transaction?.service_date || 0).getTime();
      return da - db;
    });

    return res.json({ tasks });
  } catch (error) {
    console.error('[mobileTasks/listMyTasks]', error.message);
    return res.status(500).json({ message: 'Gagal mengambil daftar task' });
  }
};

export const getMyTaskDetail = async (req, res) => {
  const employeeId = req.user?.id;
  const assignmentId = Number(req.params.assignmentId);

  if (!assignmentId) {
    return res.status(400).json({ message: 'ID assignment tidak valid' });
  }

  try {
    const row = await getAssignmentOwnedByUser(assignmentId, employeeId);
    if (!row) {
      return res.status(404).json({ message: 'Task tidak ditemukan' });
    }

    const [items] = await cleanoxPool.query(
      `SELECT
        i.id,
        i.qty,
        i.unit_label,
        s.name AS service_name,
        c.name AS category_name
       FROM tr_transaction_items i
       INNER JOIN mst_services s ON s.id = i.service_id
       LEFT JOIN mst_category c ON c.id = s.category_id
       WHERE i.transaction_id = ?
       ORDER BY i.id`,
      [row.transaction_id]
    );

    const photosMap = await listAssignmentPhotos([row.id]);
    const customerPhotosMap = await listCustomerPhotosByTransactionIds([row.transaction_id]);
    const serviceLabelMap = await buildServiceLabelMap([row.transaction_id]);
    const shared = await buildSharedContextForRow(row);
    const itemEvidenceContext =
      String(row.service_mode) !== 'take_home'
        ? await buildItemEvidenceContext(cleanoxPool, row.transaction_id, items)
        : null;
    const takehomeUnits =
      String(row.service_mode) === 'take_home'
        ? await loadTakehomeUnits(cleanoxPool, row.transaction_id)
        : [];
    return res.json({
      task: mapTaskRow(
        row,
        photosMap.get(Number(row.id)) || [],
        customerPhotosMap.get(Number(row.transaction_id)) || [],
        takehomeUnits,
        serviceLabelMap.get(Number(row.transaction_id)) || null,
        shared,
        itemEvidenceContext
      ),
      items: enrichItemsWithEvidence(items, itemEvidenceContext),
    });
  } catch (error) {
    console.error('[mobileTasks/getMyTaskDetail]', error.message);
    return res.status(500).json({ message: 'Gagal mengambil detail task' });
  }
};

export const listReplacementCandidates = async (req, res) => {
  const employeeId = req.user?.id;
  const assignmentId = Number(req.params.assignmentId);

  if (!assignmentId) {
    return res.status(400).json({ message: 'ID assignment tidak valid' });
  }

  const connection = await cleanoxPool.getConnection();
  try {
    const row = await getAssignmentOwnedByUser(assignmentId, employeeId);
    if (!row) {
      return res.status(404).json({ message: 'Task tidak ditemukan' });
    }
    if (row.assignment_status !== 'Assigned') {
      return res.status(409).json({ message: 'Hanya task On Review yang bisa memilih pengganti' });
    }

    const serviceDateKey = formatServiceDateKey(row.service_date);
    const busyIds = await getBusyEmployeeIdsOnDate(connection, row.service_date);

    const [txAssignments] = await connection.query(
      `SELECT employee_id FROM tr_worker_assignments WHERE transaction_id = ?`,
      [row.transaction_id]
    );
    const onThisTx = new Set(txAssignments.map((item) => Number(item.employee_id)));

    const [employees] = await aloraPool.query(
      `SELECT employee_id, full_name, phone_number
       FROM mst_employee
       WHERE company_id = 3
         AND exit_date IS NULL
       ORDER BY full_name`
    );

    const candidates = employees.filter((emp) => {
      const id = Number(emp.employee_id);
      if (id === Number(employeeId)) return false;
      if (onThisTx.has(id)) return false;
      if (busyIds.has(id)) return false;
      return true;
    });

    return res.json({
      service_date: serviceDateKey,
      candidates,
    });
  } catch (error) {
    console.error('[mobileTasks/listReplacementCandidates]', error.message);
    return res.status(500).json({ message: 'Gagal mengambil kandidat pengganti' });
  } finally {
    connection.release();
  }
};

export const acceptTask = async (req, res) => {
  const employeeId = req.user?.id;
  const assignmentId = Number(req.params.assignmentId);

  if (!assignmentId) {
    return res.status(400).json({ message: 'ID assignment tidak valid' });
  }

  const connection = await cleanoxPool.getConnection();
  try {
    await connection.beginTransaction();

    const [[row]] = await connection.query(
      `SELECT a.*, t.customer_name
       FROM tr_worker_assignments a
       INNER JOIN tr_transactions t ON t.id = a.transaction_id
       WHERE a.id = ? AND a.employee_id = ?
         AND COALESCE(t.is_history_entry, 0) = 0
       FOR UPDATE`,
      [assignmentId, employeeId]
    );

    if (!row) {
      await connection.rollback();
      return res.status(404).json({ message: 'Task tidak ditemukan' });
    }
    if (row.assignment_status !== 'Assigned') {
      await connection.rollback();
      return res.status(409).json({ message: 'Task sudah direspons sebelumnya' });
    }

    await connection.query(
      `UPDATE tr_worker_assignments
       SET assignment_status = 'In_Schedule',
           responded_at = NOW(),
           updated_at = NOW()
       WHERE id = ?`,
      [assignmentId]
    );

    await createPosTracking(
      connection,
      row.transaction_id,
      'Assigned',
      'Task In Schedule',
      `${row.employee_name} menerima tugas untuk ${row.customer_name} (In Schedule)`,
      employeeId
    );

    await syncTransactionStatusFromAssignments(connection, row.transaction_id);

    await connection.commit();
    return res.json({ message: 'Tugas diterima — In Schedule' });
  } catch (error) {
    await connection.rollback();
    console.error('[mobileTasks/acceptTask]', error.message);
    return res.status(500).json({ message: 'Gagal menerima tugas' });
  } finally {
    connection.release();
  }
};

export const startTask = async (req, res) => {
  const employeeId = req.user?.id;
  const assignmentId = Number(req.params.assignmentId);
  const files = req.files || {};
  const latitude = req.body.latitude != null && req.body.latitude !== '' ? Number(req.body.latitude) : null;
  const longitude = req.body.longitude != null && req.body.longitude !== '' ? Number(req.body.longitude) : null;
  const isAdmin = Boolean(req.actingAdmin);
  const locationName = isAdmin ? ADMIN_ARRIVAL_LOCATION : req.body.location_name || null;

  if (!assignmentId) {
    return res.status(400).json({ message: 'ID assignment tidak valid' });
  }

  const connection = await cleanoxPool.getConnection();
  try {
    await connection.beginTransaction();

    const [[row]] = await connection.query(
      `SELECT a.*, t.customer_name, t.service_mode
       FROM tr_worker_assignments a
       INNER JOIN tr_transactions t ON t.id = a.transaction_id
       WHERE a.id = ? AND a.employee_id = ?
         AND COALESCE(t.is_history_entry, 0) = 0
       FOR UPDATE`,
      [assignmentId, employeeId]
    );

    if (!row) {
      await connection.rollback();
      return res.status(404).json({ message: 'Task tidak ditemukan' });
    }
    if (row.assignment_status !== 'In_Schedule') {
      await connection.rollback();
      return res.status(409).json({ message: 'Hanya task In Schedule yang bisa dimulai' });
    }

    const isTakeHome = String(row.service_mode) === 'take_home';

    if (isTakeHome) {
      await connection.query(
        `UPDATE tr_worker_assignments
         SET assignment_status = 'On_Progress',
             started_at = NOW(),
             updated_at = NOW()
         WHERE id = ?`,
        [assignmentId]
      );

      await createPosTracking(
        connection,
        row.transaction_id,
        'In_Progress',
        'Task On Progress',
        `${row.employee_name} mengambil order take-home untuk ${row.customer_name}`,
        employeeId
      );

      await cascadePeersToOnProgress(connection, row.transaction_id, assignmentId);
      await syncTransactionStatusFromAssignments(connection, row.transaction_id);
      await connection.commit();
      return res.json({ message: 'Order diambil — On Progress' });
    }

    if (!files.arrival_photo?.[0]) {
      await connection.rollback();
      return res.status(400).json({ message: 'Foto bukti kedatangan wajib diambil' });
    }
    if (!isAdmin && (latitude == null || Number.isNaN(latitude) || longitude == null || Number.isNaN(longitude))) {
      await connection.rollback();
      return res.status(400).json({ message: 'Lokasi GPS wajib disertakan bersama foto kedatangan' });
    }

    let adminStartedAt = null;
    if (isAdmin) {
      try {
        adminStartedAt = parseWorkDateTime(req.body.started_at, 'Jam mulai').sql;
      } catch (error) {
        await connection.rollback();
        return res.status(400).json({ message: error.message });
      }
    }

    const arrivalPhoto = await saveTaskEvidencePhoto(
      employeeId,
      assignmentId,
      'arrival',
      files.arrival_photo[0]
    );

    await connection.query(
      `UPDATE tr_worker_assignments
       SET assignment_status = 'On_Progress',
           started_at = COALESCE(?, NOW()),
           arrival_photo_file = ?,
           arrival_photo_path = ?,
           arrival_latitude = ?,
           arrival_longitude = ?,
           arrival_location_name = ?,
           arrival_at = COALESCE(?, NOW()),
           updated_at = NOW()
       WHERE id = ?`,
      [
        adminStartedAt,
        arrivalPhoto.file,
        arrivalPhoto.path,
        latitude,
        longitude,
        locationName,
        adminStartedAt,
        assignmentId,
      ]
    );

    await createPosTracking(
      connection,
      row.transaction_id,
      'In_Progress',
      'Task On Progress',
      `${row.employee_name} memulai pengerjaan untuk ${row.customer_name} dengan bukti kedatangan`,
      employeeId
    );

    await cascadePeersToOnProgress(connection, row.transaction_id, assignmentId);
    await syncTransactionStatusFromAssignments(connection, row.transaction_id);

    await connection.commit();
    return res.json({ message: 'Pengerjaan dimulai — On Progress' });
  } catch (error) {
    await connection.rollback();
    console.error('[mobileTasks/startTask]', error.message);
    return res.status(500).json({ message: 'Gagal memulai pengerjaan' });
  } finally {
    connection.release();
  }
};

export const advanceTakehomeStage = async (req, res) => {
  const employeeId = req.user?.id;
  const assignmentId = Number(req.params.assignmentId);
  const stage = String(req.params.stage || '').trim();

  if (!assignmentId) {
    return res.status(400).json({ message: 'ID assignment tidak valid' });
  }
  if (!isValidTakehomeStage(stage)) {
    return res.status(400).json({ message: 'Stage take-home tidak valid' });
  }
  if (!req.file) {
    return res.status(400).json({ message: 'Foto stage wajib diambil' });
  }

  const connection = await cleanoxPool.getConnection();
  try {
    await connection.beginTransaction();

    const [[row]] = await connection.query(
      `SELECT a.*, t.customer_name, t.service_mode
       FROM tr_worker_assignments a
       INNER JOIN tr_transactions t ON t.id = a.transaction_id
       WHERE a.id = ? AND a.employee_id = ?
         AND COALESCE(t.is_history_entry, 0) = 0
       FOR UPDATE`,
      [assignmentId, employeeId]
    );

    if (!row) {
      await connection.rollback();
      return res.status(404).json({ message: 'Task tidak ditemukan' });
    }
    if (String(row.service_mode) !== 'take_home') {
      await connection.rollback();
      return res.status(400).json({ message: 'Stage take-home hanya untuk transaksi Take Home' });
    }
    if (row.assignment_status !== 'On_Progress') {
      await connection.rollback();
      return res.status(409).json({ message: 'Hanya task On Progress yang bisa mengisi stage' });
    }

    const { error, unit } = await saveTakehomeUnitStage(connection, {
      transactionId: row.transaction_id,
      stage,
      body: req.body,
      file: req.file,
      employeeId,
      employeeName: row.employee_name || `Pekerja #${employeeId}`,
    });
    if (error) {
      await connection.rollback();
      return res.status(400).json({ message: error });
    }

    await createPosTracking(
      connection,
      row.transaction_id,
      'In_Progress',
      `Take Home: ${TAKEHOME_STAGE_LABELS[stage]}`,
      `${row.employee_name} menyelesaikan stage ${TAKEHOME_STAGE_LABELS[stage]} (${unit.label}) untuk ${row.customer_name}`,
      employeeId
    );

    await connection.commit();

    const updatedUnits = await loadTakehomeUnits(cleanoxPool, row.transaction_id);
    const photosMap = await listAssignmentPhotos([assignmentId]);
    const refreshed = await getAssignmentOwnedByUser(assignmentId, employeeId);
    const shared = await buildSharedContextForRow(refreshed || row);

    return res.json({
      message: `Stage ${TAKEHOME_STAGE_LABELS[stage]} tersimpan`,
      takehome_units: mapTakehomeUnitsDto(updatedUnits, {
        photoPathBuilder: toMobileTakehomePhotoPath,
      }),
      evidence: mapEvidence(
        refreshed || row,
        photosMap.get(assignmentId) || [],
        updatedUnits,
        shared
      ),
    });
  } catch (error) {
    await connection.rollback();
    console.error('[mobileTasks/advanceTakehomeStage]', error.message);
    return res.status(500).json({ message: 'Gagal menyimpan stage take-home' });
  } finally {
    connection.release();
  }
};

/** Nota whose evidence an admin may change, or the reason it cannot be changed. */
async function findEditableEvidenceNota(transactionId) {
  const [[transaction]] = await cleanoxPool.query(
    `SELECT status, service_mode, is_history_entry FROM tr_transactions WHERE id = ?`,
    [transactionId || 0]
  );
  if (!transaction) {
    return { error: { status: 404, message: 'Transaksi POS tidak ditemukan' } };
  }
  if (
    transaction.status === 'Cancelled'
    || isTakeHomeServiceMode(transaction.service_mode)
    || Number(transaction.is_history_entry)
  ) {
    return { error: { status: 400, message: 'Foto nota ini tidak bisa diubah' } };
  }
  return { transaction };
}

function logAdminEvidence(req, transactionId, status, action) {
  const adminName = req.user.name || req.user.username || `#${req.user.id}`;
  return createPosTracking(
    cleanoxPool,
    transactionId,
    status,
    'Diisi admin',
    `${adminName} ${action}`,
    req.user.id
  ).catch((error) => console.error('[pos/adminEvidence] log', error.message));
}

/** Admin adds a before/after photo from the nota page, whatever the task status is. */
export const uploadAdminEvidencePhoto = async (req, res) => {
  const transactionId = Number(req.params.id);
  const transactionItemId = Number(req.params.itemId);
  const { kind } = req.params;

  if (!['before', 'after'].includes(kind)) {
    return res.status(400).json({ message: 'Jenis foto tidak valid' });
  }
  const file = req.files?.[`${kind}_photo`]?.[0];
  if (!file) {
    return res.status(400).json({ message: 'Pilih foto terlebih dahulu' });
  }

  try {
    const { transaction, error } = await findEditableEvidenceNota(transactionId);
    if (error) {
      return res.status(error.status).json({ message: error.message });
    }
    if (!(await assertTransactionItemOwned(transactionId, transactionItemId))) {
      return res.status(400).json({ message: 'Item layanan tidak valid untuk transaksi ini' });
    }

    // The admin names who did the work; the file name carries that worker's id.
    const [[assignment]] = await cleanoxPool.query(
      `SELECT id, employee_id, employee_name
       FROM tr_worker_assignments
       WHERE id = ? AND transaction_id = ? AND assignment_status <> 'Rejected'`,
      [Number(req.body.assignment_id) || 0, transactionId]
    );
    if (!assignment) {
      return res.status(400).json({ message: 'Pilih worker untuk foto ini' });
    }

    const grouped = await loadSharedPhotosGrouped(cleanoxPool, transactionId);
    const photoCount = grouped.byItem.get(transactionItemId)?.[kind]?.length || 0;
    if (photoCount >= MAX_PHOTOS_PER_KIND_PER_ITEM) {
      return res.status(400).json({
        message: `Maksimal ${MAX_PHOTOS_PER_KIND_PER_ITEM} foto ${kind} per layanan`,
      });
    }

    const photo = await saveTaskEvidencePhoto(
      assignment.employee_id,
      assignment.id,
      kind,
      file,
      { transactionItemId }
    );
    await cleanoxPool.query(
      `INSERT INTO tr_worker_assignment_photos
        (assignment_id, transaction_item_id, kind, photo_file, photo_path, sort_order, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NOW())`,
      [assignment.id, transactionItemId, kind, photo.file, photo.path, photoCount]
    );

    await logAdminEvidence(
      req,
      transactionId,
      transaction.status,
      `menambah foto ${kind} atas nama ${assignment.employee_name}`
    );

    return res.json({ message: 'Foto ditambahkan' });
  } catch (error) {
    console.error('[pos/uploadAdminEvidencePhoto]', error.message);
    return res.status(500).json({ message: 'Gagal mengunggah foto' });
  }
};

export const deleteAdminEvidencePhoto = async (req, res) => {
  const transactionId = Number(req.params.id);

  try {
    const { transaction, error } = await findEditableEvidenceNota(transactionId);
    if (error) {
      return res.status(error.status).json({ message: error.message });
    }

    const [[photo]] = await cleanoxPool.query(
      `SELECT p.*
       FROM tr_worker_assignment_photos p
       INNER JOIN tr_worker_assignments a ON a.id = p.assignment_id
       WHERE p.id = ? AND a.transaction_id = ?`,
      [Number(req.params.photoId) || 0, transactionId]
    );
    if (!photo) {
      return res.status(404).json({ message: 'Foto tidak ditemukan' });
    }

    await removeEvidencePhoto(photo);
    await logAdminEvidence(req, transactionId, transaction.status, `menghapus foto ${photo.kind}`);

    return res.json({ message: 'Foto dihapus' });
  } catch (error) {
    console.error('[pos/deleteAdminEvidencePhoto]', error.message);
    return res.status(500).json({ message: 'Gagal menghapus foto' });
  }
};

const ADMIN_STATUS_ORDER = ['Assigned', 'In_Schedule', 'On_Progress', 'Done'];

/** Admin moves one chosen worker forward; the nota status and pricing follow from it. */
export const updateAdminAssignmentStatus = async (req, res) => {
  const transactionId = Number(req.params.id);
  const assignmentId = Number(req.params.assignmentId);
  const status = String(req.body?.status || '');

  let startedAt = null;
  let completedAt = null;
  try {
    if (status === 'Done') {
      ({ startedAt, completedAt } = parseAdminWorkTime(req.body));
    } else if (status === 'On_Progress') {
      startedAt = parseWorkDateTime(req.body?.started_at, 'Jam mulai').sql;
    }
  } catch (error) {
    return res.status(400).json({ message: error.message });
  }

  const { error: notaError } = await findEditableEvidenceNota(transactionId);
  if (notaError) {
    return res.status(notaError.status).json({ message: notaError.message });
  }

  const connection = await cleanoxPool.getConnection();
  try {
    await connection.beginTransaction();

    const [[assignment]] = await connection.query(
      `SELECT employee_name, assignment_status
       FROM tr_worker_assignments
       WHERE id = ? AND transaction_id = ?
       FOR UPDATE`,
      [assignmentId || 0, transactionId]
    );
    if (!assignment) {
      await connection.rollback();
      return res.status(404).json({ message: 'Worker tidak ditemukan di nota ini' });
    }

    const currentStep = ADMIN_STATUS_ORDER.indexOf(assignment.assignment_status);
    if (currentStep < 0 || ADMIN_STATUS_ORDER.indexOf(status) <= currentStep) {
      await connection.rollback();
      return res.status(409).json({
        message: `Status ${assignment.assignment_status} tidak bisa diubah menjadi ${status}`,
      });
    }

    await connection.query(
      `UPDATE tr_worker_assignments
       SET assignment_status = ?,
           responded_at = COALESCE(responded_at, NOW()),
           started_at = COALESCE(?, started_at),
           completed_at = COALESCE(?, completed_at),
           updated_at = NOW()
       WHERE id = ?`,
      [status, startedAt, completedAt, assignmentId]
    );

    await syncTransactionStatusFromAssignments(connection, transactionId);

    const [[remaining]] = await connection.query(
      `SELECT COUNT(*) AS total
       FROM tr_worker_assignments
       WHERE transaction_id = ?
         AND assignment_status NOT IN ('Done', 'Cancelled', 'Rejected', 'Replaced')`,
      [transactionId]
    );
    if (status === 'Done' && Number(remaining.total) === 0) {
      await finalizeGeneralCleaningPricing(connection, transactionId, { actorId: req.user.id });
    }

    await connection.commit();

    const [[transaction]] = await cleanoxPool.query(
      `SELECT status FROM tr_transactions WHERE id = ?`,
      [transactionId]
    );
    await logAdminEvidence(
      req,
      transactionId,
      transaction.status,
      `mengubah status ${assignment.employee_name} menjadi ${status}`
    );

    return res.json({ message: 'Status worker diperbarui' });
  } catch (error) {
    await connection.rollback();
    console.error('[pos/updateAdminAssignmentStatus]', error.message);
    return res.status(500).json({ message: error.message || 'Gagal mengubah status worker' });
  } finally {
    connection.release();
  }
};

export const uploadBeforePhoto = async (req, res) => {
  const employeeId = req.user?.id;
  const assignmentId = Number(req.params.assignmentId);
  const files = req.files || {};
  const transactionItemId = Number(req.body.transaction_item_id);

  if (!assignmentId) {
    return res.status(400).json({ message: 'ID assignment tidak valid' });
  }
  if (!files.before_photo?.[0]) {
    return res.status(400).json({ message: 'Foto before wajib diambil' });
  }

  try {
    const row = await getAssignmentOwnedByUser(assignmentId, employeeId);
    if (!row) {
      return res.status(404).json({ message: 'Task tidak ditemukan' });
    }
    if (row.assignment_status !== 'On_Progress') {
      return res.status(409).json({ message: 'Foto before hanya untuk task On Progress' });
    }

    const isHome = String(row.service_mode) !== 'take_home';
    if (isHome) {
      if (!transactionItemId) {
        return res.status(400).json({ message: 'transaction_item_id wajib untuk foto per layanan' });
      }
      const ownedItem = await assertTransactionItemOwned(row.transaction_id, transactionItemId);
      if (!ownedItem) {
        return res.status(400).json({ message: 'Item layanan tidak valid untuk transaksi ini' });
      }
      const currentCount = await countItemPhotos(cleanoxPool, row.transaction_id, transactionItemId, 'before');
      if (currentCount >= MAX_PHOTOS_PER_KIND_PER_ITEM) {
        return res.status(400).json({
          message: `Maksimal ${MAX_PHOTOS_PER_KIND_PER_ITEM} foto before per layanan`,
        });
      }
    } else {
      const sharedPhotos = await loadSharedBeforeAfterPhotos(cleanoxPool, row.transaction_id);
      if (sharedPhotos.before.length >= MAX_PHOTOS_PER_KIND_PER_ITEM) {
        return res.status(400).json({
          message: `Maksimal ${MAX_PHOTOS_PER_KIND_PER_ITEM} foto before`,
        });
      }
    }

    const photo = await saveTaskEvidencePhoto(
      employeeId,
      assignmentId,
      'before',
      files.before_photo[0],
      { transactionItemId: isHome ? transactionItemId : null }
    );
    const grouped = isHome
      ? await loadSharedPhotosGrouped(cleanoxPool, row.transaction_id)
      : null;
    const sortOrder = isHome
      ? (grouped?.byItem?.get(transactionItemId)?.before?.length || 0)
      : (await loadSharedBeforeAfterPhotos(cleanoxPool, row.transaction_id)).before.length;
    const [insertResult] = await cleanoxPool.query(
      `INSERT INTO tr_worker_assignment_photos
        (assignment_id, transaction_item_id, kind, photo_file, photo_path, sort_order, created_at)
       VALUES (?, ?, 'before', ?, ?, ?, NOW())`,
      [
        assignmentId,
        isHome ? transactionItemId : null,
        photo.file,
        photo.path,
        sortOrder,
      ]
    );

    await cleanoxPool.query(
      `UPDATE tr_worker_assignments
       SET before_photo_file = ?,
           before_photo_path = ?,
           before_photo_at = NOW(),
           updated_at = NOW()
       WHERE id = ?`,
      [photo.file, photo.path, assignmentId]
    );

    const photosMap = await listAssignmentPhotos([assignmentId]);
    const shared = await buildSharedContextForRow(row);
    const [items] = await cleanoxPool.query(
      `SELECT i.id, i.qty, i.unit_label, s.name AS service_name, c.name AS category_name
       FROM tr_transaction_items i
       INNER JOIN mst_services s ON s.id = i.service_id
       LEFT JOIN mst_category c ON c.id = s.category_id
       WHERE i.transaction_id = ?
       ORDER BY i.id`,
      [row.transaction_id]
    );
    const itemEvidenceContext = isHome
      ? await buildItemEvidenceContext(cleanoxPool, row.transaction_id, items)
      : null;
    const evidence = mapEvidence(row, photosMap.get(assignmentId) || [], null, shared, itemEvidenceContext);
    return res.json({
      message: 'Foto before tersimpan',
      photo: {
        id: insertResult.insertId,
        photo_path: photo.path,
        transaction_item_id: isHome ? transactionItemId : null,
      },
      evidence,
    });
  } catch (error) {
    console.error('[mobileTasks/uploadBeforePhoto]', error.message);
    return res.status(500).json({ message: 'Gagal menyimpan foto before' });
  }
};

export const uploadAfterPhoto = async (req, res) => {
  const employeeId = req.user?.id;
  const assignmentId = Number(req.params.assignmentId);
  const files = req.files || {};
  const transactionItemId = Number(req.body.transaction_item_id);

  if (!assignmentId) {
    return res.status(400).json({ message: 'ID assignment tidak valid' });
  }
  if (!files.after_photo?.[0]) {
    return res.status(400).json({ message: 'Foto after wajib diambil' });
  }

  const connection = await cleanoxPool.getConnection();
  try {
    await connection.beginTransaction();

    const [[row]] = await connection.query(
      `SELECT a.*, t.customer_name, t.service_mode
       FROM tr_worker_assignments a
       INNER JOIN tr_transactions t ON t.id = a.transaction_id
       WHERE a.id = ? AND a.employee_id = ?
         AND COALESCE(t.is_history_entry, 0) = 0
       FOR UPDATE`,
      [assignmentId, employeeId]
    );

    if (!row) {
      await connection.rollback();
      return res.status(404).json({ message: 'Task tidak ditemukan' });
    }
    if (row.assignment_status !== 'On_Progress') {
      await connection.rollback();
      return res.status(409).json({ message: 'Foto after hanya untuk task On Progress' });
    }
    if (!row.started_at) {
      await connection.rollback();
      return res.status(400).json({
        message: 'Mulai pengerjaan terlebih dahulu sebelum mengambil foto after',
      });
    }

    const isHome = String(row.service_mode) !== 'take_home';
    const grouped = await loadSharedPhotosGrouped(connection, row.transaction_id);

    if (isHome) {
      if (!transactionItemId) {
        await connection.rollback();
        return res.status(400).json({ message: 'transaction_item_id wajib untuk foto per layanan' });
      }
      const ownedItem = await assertTransactionItemOwned(row.transaction_id, transactionItemId, connection);
      if (!ownedItem) {
        await connection.rollback();
        return res.status(400).json({ message: 'Item layanan tidak valid untuk transaksi ini' });
      }
      const itemBucket = grouped.byItem.get(transactionItemId) || { before: [], after: [] };
      if (itemBucket.before.length < 1) {
        await connection.rollback();
        return res.status(400).json({ message: 'Ambil foto before untuk layanan ini terlebih dahulu' });
      }
      if (itemBucket.after.length >= MAX_PHOTOS_PER_KIND_PER_ITEM) {
        await connection.rollback();
        return res.status(400).json({
          message: `Maksimal ${MAX_PHOTOS_PER_KIND_PER_ITEM} foto after per layanan`,
        });
      }
    } else {
      const sharedPhotos = await loadSharedBeforeAfterPhotos(connection, row.transaction_id);
      const sharedSurvey = await loadSharedSurvey(connection, row.transaction_id);
      const sharedArrival = await loadSharedArrival(connection, row.transaction_id);
      const shared = {
        before: sharedPhotos.before,
        after: sharedPhotos.after,
        survey: sharedSurvey,
        arrival: sharedArrival,
        hasArrival: sharedArrival.hasArrival,
      };
      const existingEvidence = mapEvidence(row, [], null, shared);
      if (!existingEvidence.has_before) {
        await connection.rollback();
        return res.status(400).json({ message: 'Ambil foto before terlebih dahulu' });
      }
      if (sharedPhotos.after.length >= MAX_PHOTOS_PER_KIND_PER_ITEM) {
        await connection.rollback();
        return res.status(400).json({
          message: `Maksimal ${MAX_PHOTOS_PER_KIND_PER_ITEM} foto after`,
        });
      }
    }

    const photo = await saveTaskEvidencePhoto(
      employeeId,
      assignmentId,
      'after',
      files.after_photo[0],
      { transactionItemId: isHome ? transactionItemId : null }
    );
    const sortOrder = isHome
      ? (grouped.byItem.get(transactionItemId)?.after?.length || 0)
      : (await loadSharedBeforeAfterPhotos(connection, row.transaction_id)).after.length;
    const [insertResult] = await connection.query(
      `INSERT INTO tr_worker_assignment_photos
        (assignment_id, transaction_item_id, kind, photo_file, photo_path, sort_order, created_at)
       VALUES (?, ?, 'after', ?, ?, ?, NOW())`,
      [
        assignmentId,
        isHome ? transactionItemId : null,
        photo.file,
        photo.path,
        sortOrder,
      ]
    );

    await connection.query(
      `UPDATE tr_worker_assignments
       SET after_photo_file = ?,
           after_photo_path = ?,
           after_photo_at = NOW(),
           updated_at = NOW()
       WHERE id = ?`,
      [photo.file, photo.path, assignmentId]
    );

    await connection.commit();

    const photosMap = await listAssignmentPhotos([assignmentId]);
    const sharedAfterUpload = await buildSharedContextForRow({
      ...row,
      after_photo_file: photo.file,
      after_photo_path: photo.path,
    });
    const [items] = await cleanoxPool.query(
      `SELECT i.id, i.qty, i.unit_label, s.name AS service_name, c.name AS category_name
       FROM tr_transaction_items i
       INNER JOIN mst_services s ON s.id = i.service_id
       LEFT JOIN mst_category c ON c.id = s.category_id
       WHERE i.transaction_id = ?
       ORDER BY i.id`,
      [row.transaction_id]
    );
    const itemEvidenceContext = isHome
      ? await buildItemEvidenceContext(cleanoxPool, row.transaction_id, items)
      : null;
    const evidence = mapEvidence(
      { ...row, after_photo_file: photo.file, after_photo_path: photo.path },
      photosMap.get(assignmentId) || [],
      null,
      sharedAfterUpload,
      itemEvidenceContext
    );
    return res.json({
      message: 'Foto after tersimpan',
      photo: {
        id: insertResult.insertId,
        photo_path: photo.path,
        transaction_item_id: isHome ? transactionItemId : null,
      },
      evidence,
    });
  } catch (error) {
    await connection.rollback();
    console.error('[mobileTasks/uploadAfterPhoto]', error.message);
    const isDuration = /Durasi pengerjaan tidak valid/i.test(String(error.message || ''));
    return res.status(isDuration ? 400 : 500).json({
      message: isDuration
        ? error.message
        : error.message || 'Gagal menyimpan foto after',
    });
  } finally {
    connection.release();
  }
};

export const upsertItemWorkNote = async (req, res) => {
  const employeeId = req.user?.id;
  const assignmentId = Number(req.params.assignmentId);
  const itemId = Number(req.params.itemId);
  const workNoteRaw = req.body?.work_note;
  const workNote =
    workNoteRaw == null || String(workNoteRaw).trim() === ''
      ? null
      : String(workNoteRaw).trim();

  if (!assignmentId || !itemId) {
    return res.status(400).json({ message: 'ID assignment/item tidak valid' });
  }

  try {
    const row = await getAssignmentOwnedByUser(assignmentId, employeeId);
    if (!row) {
      return res.status(404).json({ message: 'Task tidak ditemukan' });
    }
    if (String(row.service_mode) === 'take_home') {
      return res.status(400).json({ message: 'Catatan per layanan hanya untuk home service' });
    }
    if (row.assignment_status !== 'On_Progress') {
      return res.status(409).json({ message: 'Catatan hanya untuk task On Progress' });
    }

    const ownedItem = await assertTransactionItemOwned(row.transaction_id, itemId);
    if (!ownedItem) {
      return res.status(400).json({ message: 'Item layanan tidak valid untuk transaksi ini' });
    }

    await cleanoxPool.query(
      `INSERT INTO tr_transaction_item_work_notes
        (transaction_id, transaction_item_id, work_note, updated_by_employee_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, NOW(), NOW())
       ON DUPLICATE KEY UPDATE
         work_note = VALUES(work_note),
         updated_by_employee_id = VALUES(updated_by_employee_id),
         updated_at = NOW()`,
      [row.transaction_id, itemId, workNote, employeeId]
    );

    const [items] = await cleanoxPool.query(
      `SELECT i.id, i.qty, i.unit_label, s.name AS service_name, c.name AS category_name
       FROM tr_transaction_items i
       INNER JOIN mst_services s ON s.id = i.service_id
       LEFT JOIN mst_category c ON c.id = s.category_id
       WHERE i.transaction_id = ?
       ORDER BY i.id`,
      [row.transaction_id]
    );
    const itemEvidenceContext = await buildItemEvidenceContext(cleanoxPool, row.transaction_id, items);
    const itemRow = enrichItemsWithEvidence(items, itemEvidenceContext).find(
      (item) => Number(item.id) === itemId
    );

    return res.json({
      message: 'Catatan layanan tersimpan',
      item: itemRow || null,
      evidence: mapEvidence(
        row,
        [],
        null,
        await buildSharedContextForRow(row),
        itemEvidenceContext
      ),
    });
  } catch (error) {
    console.error('[mobileTasks/upsertItemWorkNote]', error.message);
    return res.status(500).json({ message: 'Gagal menyimpan catatan layanan' });
  }
};

/** Deletes the photo row and file, then points the assignment's legacy columns at what is left. */
async function removeEvidencePhoto(photo) {
  const photoId = photo.id;
  const photoOwnerAssignmentId = Number(photo.assignment_id);

  await cleanoxPool.query(`DELETE FROM tr_worker_assignment_photos WHERE id = ?`, [photoId]);

  const diskPath = path.join(TASK_EVIDENCE_BASE, path.basename(photo.photo_file || ''));
  if (photo.photo_file && fs.existsSync(diskPath)) {
    try {
      fs.unlinkSync(diskPath);
    } catch {
      // ignore disk cleanup failure
    }
  }

  const [[latest]] = await cleanoxPool.query(
    `SELECT photo_file, photo_path, created_at
     FROM tr_worker_assignment_photos
     WHERE assignment_id = ? AND kind = ?
     ORDER BY sort_order DESC, id DESC
     LIMIT 1`,
    [photoOwnerAssignmentId, photo.kind]
  );

  if (photo.kind === 'before') {
    await cleanoxPool.query(
      `UPDATE tr_worker_assignments
       SET before_photo_file = ?,
           before_photo_path = ?,
           before_photo_at = ?,
           updated_at = NOW()
       WHERE id = ?`,
      [
        latest?.photo_file || null,
        latest?.photo_path || null,
        latest?.created_at || null,
        photoOwnerAssignmentId,
      ]
    );
  } else if (photo.kind === 'after') {
    await cleanoxPool.query(
      `UPDATE tr_worker_assignments
       SET after_photo_file = ?,
           after_photo_path = ?,
           after_photo_at = ?,
           updated_at = NOW()
       WHERE id = ?`,
      [
        latest?.photo_file || null,
        latest?.photo_path || null,
        latest?.created_at || null,
        photoOwnerAssignmentId,
      ]
    );
  }
}

export const deleteAssignmentPhoto = async (req, res) => {
  const employeeId = req.user?.id;
  const assignmentId = Number(req.params.assignmentId);
  const photoId = Number(req.params.photoId);

  if (!assignmentId || !photoId) {
    return res.status(400).json({ message: 'ID assignment/foto tidak valid' });
  }

  try {
    const row = await getAssignmentOwnedByUser(assignmentId, employeeId);
    if (!row) {
      return res.status(404).json({ message: 'Task tidak ditemukan' });
    }
    if (row.assignment_status !== 'On_Progress') {
      return res.status(409).json({ message: 'Hapus foto hanya untuk task On Progress' });
    }

    const sharedPhotos = await loadSharedBeforeAfterPhotos(cleanoxPool, row.transaction_id);
    const allowedAssignmentIds = new Set(sharedPhotos.assignmentIds || []);

    const [[photo]] = await cleanoxPool.query(
      `SELECT *
       FROM tr_worker_assignment_photos
       WHERE id = ?`,
      [photoId]
    );
    if (!photo || !allowedAssignmentIds.has(Number(photo.assignment_id))) {
      return res.status(404).json({ message: 'Foto tidak ditemukan' });
    }

    await removeEvidencePhoto(photo);

    const refreshed = await getAssignmentOwnedByUser(assignmentId, employeeId);
    const photosMap = await listAssignmentPhotos([assignmentId]);
    const shared = await buildSharedContextForRow(refreshed || row);
    return res.json({
      message: 'Foto berhasil dihapus',
      evidence: mapEvidence(refreshed || row, photosMap.get(assignmentId) || [], null, shared),
    });
  } catch (error) {
    console.error('[mobileTasks/deleteAssignmentPhoto]', error.message);
    return res.status(500).json({ message: 'Gagal menghapus foto' });
  }
};

export const submitSurvey = async (req, res) => {
  const employeeId = req.user?.id;
  const assignmentId = Number(req.params.assignmentId);
  const layananList = normalizeLayananList(req.body?.layanan);
  const csatScore = Number(req.body?.csat_score ?? req.body?.overall ?? req.body?.rating);
  const npsScore = Number(req.body?.nps_score);
  const tagsList = normalizeTagsList(req.body?.tags);
  const feedbackText = normalizeFeedbackText(req.body?.feedback_text ?? req.body?.note);
  const csatLabel = csatLabelFromScore(csatScore);
  const npsCategory = npsCategoryFromScore(npsScore);

  if (!assignmentId) {
    return res.status(400).json({ message: 'ID assignment tidak valid' });
  }
  if (layananList.length === 0) {
    return res.status(400).json({ message: 'Pilih minimal satu layanan' });
  }
  if (!Number.isInteger(csatScore) || csatScore < 1 || csatScore > 5 || !csatLabel) {
    return res.status(400).json({ message: 'Skor CSAT wajib diisi (1–5)' });
  }
  if (!Number.isInteger(npsScore) || npsScore < 0 || npsScore > 10 || !npsCategory) {
    return res.status(400).json({ message: 'Skor NPS wajib diisi (0–10)' });
  }

  try {
    const row = await getAssignmentOwnedByUser(assignmentId, employeeId);
    if (!row) {
      return res.status(404).json({ message: 'Task tidak ditemukan' });
    }
    if (row.assignment_status !== 'On_Progress') {
      return res.status(409).json({ message: 'Survey hanya untuk task On Progress' });
    }
    const photosMap = await listAssignmentPhotos([assignmentId]);
    const takehomeUnits =
      String(row.service_mode) === 'take_home'
        ? await loadTakehomeUnits(cleanoxPool, row.transaction_id)
        : [];
    const shared = await buildSharedContextForRow(row);
    const evidence = mapEvidence(row, photosMap.get(assignmentId) || [], takehomeUnits, shared);
    if (String(row.service_mode) === 'take_home') {
      if (!evidence.has_takehome_complete) {
        return res.status(400).json({
          message: 'Lengkapi semua stage take-home (sampai Pengantaran) sebelum mengisi survey',
        });
      }
    } else if (!evidence.all_items_complete) {
      return res.status(400).json({
        message: 'Lengkapi foto before & after untuk setiap layanan sebelum mengisi survey',
      });
    }

    const surveyAnswers = {
      source: 'app',
      layanan: joinSurveyList(layananList),
      csat_score: csatScore,
      csat_label: csatLabel,
      nps_score: npsScore,
      nps_category: npsCategory,
      feedback_tags: joinSurveyList(tagsList),
      feedback_text: feedbackText,
    };

    await cleanoxPool.query(
      `UPDATE tr_worker_assignments
       SET survey_rating = ?,
           survey_note = ?,
           survey_answers = ?,
           survey_at = NOW(),
           updated_at = NOW()
       WHERE id = ?`,
      [csatScore, feedbackText, JSON.stringify(surveyAnswers), assignmentId]
    );

    try {
      await upsertCleanoxSatisfactionByNota({
        no_nota: row.transaction_no,
        nama: row.customer_name || null,
        csat_score: csatScore,
        csat_label: csatLabel,
        nps_score: npsScore,
        nps_category: npsCategory,
        feedback_tags: surveyAnswers.feedback_tags,
        feedback_text: feedbackText,
        layanan: surveyAnswers.layanan,
        user_agent: 'mobile-worker',
        ip_address: null,
      });
    } catch (syncErr) {
      console.error(
        '[mobileTasks/submitSurvey] CSAT sync failed (assignment survey kept):',
        syncErr.message
      );
    }

    const refreshed = await getAssignmentOwnedByUser(assignmentId, employeeId);
    const sharedAfter = await buildSharedContextForRow(refreshed || row);
    return res.json({
      message: 'Survey kepuasan tersimpan',
      survey_rating: csatScore,
      survey_answers: surveyAnswers,
      evidence: mapEvidence(
        refreshed || row,
        photosMap.get(assignmentId) || [],
        takehomeUnits,
        sharedAfter
      ),
    });
  } catch (error) {
    console.error('[mobileTasks/submitSurvey]', error.message);
    return res.status(500).json({ message: 'Gagal menyimpan survey kepuasan' });
  }
};

export const submitSurveyExternal = async (req, res) => {
  const employeeId = req.user?.id;
  const assignmentId = Number(req.params.assignmentId);

  if (!assignmentId) {
    return res.status(400).json({ message: 'ID assignment tidak valid' });
  }

  try {
    const row = await getAssignmentOwnedByUser(assignmentId, employeeId);
    if (!row) {
      return res.status(404).json({ message: 'Task tidak ditemukan' });
    }
    if (row.assignment_status !== 'On_Progress') {
      return res.status(409).json({ message: 'Survey hanya untuk task On Progress' });
    }

    const photosMap = await listAssignmentPhotos([assignmentId]);
    const takehomeUnits =
      String(row.service_mode) === 'take_home'
        ? await loadTakehomeUnits(cleanoxPool, row.transaction_id)
        : [];
    const shared = await buildSharedContextForRow(row);
    const evidence = mapEvidence(row, photosMap.get(assignmentId) || [], takehomeUnits, shared);

    if (String(row.service_mode) === 'take_home') {
      if (!evidence.has_takehome_complete) {
        return res.status(400).json({
          message: 'Lengkapi semua stage take-home (sampai Pengantaran) sebelum menandai survey eksternal',
        });
      }
    } else if (!evidence.all_items_complete) {
      return res.status(400).json({
        message: 'Lengkapi foto before & after untuk setiap layanan sebelum menandai survey eksternal',
      });
    }

    const surveyAnswers = { source: 'external' };

    await cleanoxPool.query(
      `UPDATE tr_worker_assignments
       SET survey_rating = NULL,
           survey_note = ?,
           survey_answers = ?,
           survey_at = NOW(),
           updated_at = NOW()
       WHERE id = ?`,
      ['Survey eksternal', JSON.stringify(surveyAnswers), assignmentId]
    );

    const refreshed = await getAssignmentOwnedByUser(assignmentId, employeeId);
    const sharedAfter = await buildSharedContextForRow(refreshed || row);
    return res.json({
      message: 'Survey eksternal ditandai',
      evidence: mapEvidence(
        refreshed || row,
        photosMap.get(assignmentId) || [],
        takehomeUnits,
        sharedAfter
      ),
    });
  } catch (error) {
    console.error('[mobileTasks/submitSurveyExternal]', error.message);
    return res.status(500).json({ message: 'Gagal menandai survey eksternal' });
  }
};

export const completeTask = async (req, res) => {
  const employeeId = req.user?.id;
  const assignmentId = Number(req.params.assignmentId);
  const completedByBundleTimer = !req.actingAdmin && Boolean(
    req.body?.completed_by_bundle_timer || req.query?.completed_by_bundle_timer
  );

  let adminWorkTime = null;
  if (req.actingAdmin) {
    try {
      adminWorkTime = parseAdminWorkTime(req.body);
    } catch (error) {
      return res.status(400).json({ message: error.message });
    }
  }

  if (!assignmentId) {
    return res.status(400).json({ message: 'ID assignment tidak valid' });
  }

  const connection = await cleanoxPool.getConnection();
  try {
    await connection.beginTransaction();

    const [[row]] = await connection.query(
      `SELECT a.*, t.customer_name, t.service_mode, t.billing_hours, t.customer_bundle_id
       FROM tr_worker_assignments a
       INNER JOIN tr_transactions t ON t.id = a.transaction_id
       WHERE a.id = ? AND a.employee_id = ?
         AND COALESCE(t.is_history_entry, 0) = 0
       FOR UPDATE`,
      [assignmentId, employeeId]
    );

    if (!row) {
      await connection.rollback();
      return res.status(404).json({ message: 'Task tidak ditemukan' });
    }
    if (row.assignment_status !== 'On_Progress') {
      await connection.rollback();
      return res.status(409).json({ message: 'Hanya task On Progress yang bisa diselesaikan' });
    }

    const photosMap = await listAssignmentPhotos([assignmentId]);
    const takehomeUnits =
      String(row.service_mode) === 'take_home'
        ? await loadTakehomeUnits(connection, row.transaction_id)
        : [];
    const shared = await buildSharedContextForRow(row);
    const evidence = mapEvidence(row, photosMap.get(assignmentId) || [], takehomeUnits, shared);

    if (!completedByBundleTimer) {
      if (!evidence.can_complete) {
        await connection.rollback();
        const missing = [];
        if (String(row.service_mode) === 'take_home') {
          if (!evidence.has_takehome_complete) missing.push('semua stage take-home');
          if (!evidence.has_survey) missing.push('survey kepuasan');
        } else {
          if (!evidence.has_arrival) missing.push('bukti kedatangan');
          if (!evidence.all_items_complete) missing.push('foto before & after per layanan');
          if (!evidence.has_survey) missing.push('survey kepuasan');
        }
        return res.status(400).json({
          message: `Lengkapi dulu ${missing.join(', ')} sebelum menyelesaikan tugas`,
        });
      }
    } else if (!row.customer_bundle_id || !(Number(row.billing_hours) > 0)) {
      await connection.rollback();
      return res.status(400).json({
        message: 'Auto-complete timer hanya untuk tugas paket dengan kuota jam',
      });
    }

    await connection.query(
      `UPDATE tr_worker_assignments
       SET assignment_status = 'Done',
           completed_at = NOW(),
           assignment_note = CASE
             WHEN ? = 1 THEN CONCAT(
               COALESCE(assignment_note, ''),
               IF(assignment_note IS NULL OR assignment_note = '', '', ' | '),
               'completed_by_bundle_timer'
             )
             ELSE assignment_note
           END,
           updated_at = NOW()
       WHERE id = ?`,
      [completedByBundleTimer ? 1 : 0, assignmentId]
    );

    await createPosTracking(
      connection,
      row.transaction_id,
      'Completed',
      completedByBundleTimer ? 'Task Done (Bundle Timer)' : 'Task Done',
      completedByBundleTimer
        ? `${row.employee_name} auto-selesai karena timer paket habis untuk ${row.customer_name}`
        : `${row.employee_name} menyelesaikan pengerjaan untuk ${row.customer_name}`,
      employeeId
    );

    await cascadePeersToDone(connection, row.transaction_id, assignmentId);
    if (adminWorkTime) {
      // Pricing reads earliest start to latest finish, so every Done worker gets the admin's times.
      await connection.query(
        `UPDATE tr_worker_assignments
         SET started_at = ?, completed_at = ?, updated_at = NOW()
         WHERE transaction_id = ? AND assignment_status = 'Done'`,
        [adminWorkTime.startedAt, adminWorkTime.completedAt, row.transaction_id]
      );
    }
    await syncTransactionStatusFromAssignments(connection, row.transaction_id);

    const [activeAssignments] = await connection.query(
      `SELECT assignment_status
       FROM tr_worker_assignments
       WHERE transaction_id = ?
         AND assignment_status NOT IN ('Cancelled', 'Rejected', 'Replaced')`,
      [row.transaction_id]
    );
    const allActiveDone =
      activeAssignments.length > 0 &&
      activeAssignments.every((assignment) => assignment.assignment_status === 'Done');
    if (allActiveDone && !completedByBundleTimer) {
      await finalizeGeneralCleaningPricing(connection, row.transaction_id, {
        actorId: employeeId,
      });
    }

    await connection.commit();
    return res.json({
      message: completedByBundleTimer
        ? 'Timer paket habis — pengerjaan otomatis selesai'
        : 'Pengerjaan selesai — Done',
    });
  } catch (error) {
    await connection.rollback();
    console.error('[mobileTasks/completeTask]', error.message);
    return res.status(500).json({
      message: error.message || 'Gagal menyelesaikan pengerjaan',
    });
  } finally {
    connection.release();
  }
};

export const rejectTask = async (req, res) => {
  const employeeId = req.user?.id;
  const assignmentId = Number(req.params.assignmentId);
  const note = String(req.body?.note || '').trim();
  const recommendedEmployeeId = Number(req.body?.recommended_employee_id);

  if (!assignmentId) {
    return res.status(400).json({ message: 'ID assignment tidak valid' });
  }
  if (note.length < 3) {
    return res.status(400).json({ message: 'Alasan reject wajib diisi (minimal 3 karakter)' });
  }
  if (!recommendedEmployeeId) {
    return res.status(400).json({ message: 'Rekomendasi pengganti wajib dipilih' });
  }

  const connection = await cleanoxPool.getConnection();
  try {
    await connection.beginTransaction();

    const [[row]] = await connection.query(
      `SELECT a.*, t.customer_name, t.service_date, t.service_mode
       FROM tr_worker_assignments a
       INNER JOIN tr_transactions t ON t.id = a.transaction_id
       WHERE a.id = ? AND a.employee_id = ?
         AND COALESCE(t.is_history_entry, 0) = 0
       FOR UPDATE`,
      [assignmentId, employeeId]
    );

    if (!row) {
      await connection.rollback();
      return res.status(404).json({ message: 'Task tidak ditemukan' });
    }
    if (String(row.service_mode || 'home_service') === 'take_home') {
      await connection.rollback();
      return res.status(400).json({ message: 'Reject tidak berlaku untuk order take-home' });
    }
    if (row.assignment_status !== 'Assigned') {
      await connection.rollback();
      return res.status(409).json({ message: 'Task sudah direspons sebelumnya' });
    }

    if (recommendedEmployeeId === Number(employeeId)) {
      await connection.rollback();
      return res.status(400).json({ message: 'Tidak bisa merekomendasikan diri sendiri' });
    }

    const [txAssignments] = await connection.query(
      `SELECT employee_id FROM tr_worker_assignments WHERE transaction_id = ?`,
      [row.transaction_id]
    );
    const onThisTx = new Set(txAssignments.map((item) => Number(item.employee_id)));
    if (onThisTx.has(recommendedEmployeeId)) {
      await connection.rollback();
      return res.status(400).json({ message: 'Kandidat sudah terkait transaksi ini' });
    }

    const serviceDateKey = formatServiceDateKey(row.service_date);
    const busyIds = await getBusyEmployeeIdsOnDate(connection, row.service_date);
    if (busyIds.has(recommendedEmployeeId)) {
      await connection.rollback();
      return res.status(400).json({ message: 'Kandidat sudah memiliki pekerjaan di tanggal layanan ini' });
    }

    const [[candidate]] = await aloraPool.query(
      `SELECT employee_id, full_name
       FROM mst_employee
       WHERE employee_id = ?
         AND company_id = 3
         AND exit_date IS NULL`,
      [recommendedEmployeeId]
    );

    if (!candidate) {
      await connection.rollback();
      return res.status(400).json({ message: 'Kandidat pengganti tidak valid' });
    }

    await connection.query(
      `UPDATE tr_worker_assignments
       SET assignment_status = 'Rejected',
           assignment_note = ?,
           recommended_employee_id = ?,
           recommended_employee_name = ?,
           responded_at = NOW(),
           updated_at = NOW()
       WHERE id = ?`,
      [note, candidate.employee_id, candidate.full_name, assignmentId]
    );

    await createPosTracking(
      connection,
      row.transaction_id,
      'Assigned',
      'Worker menolak tugas',
      `${row.employee_name} menolak tugas. Alasan: ${note}. Rekomendasi: ${candidate.full_name}`,
      employeeId
    );

    await connection.commit();
    return res.json({ message: 'Tugas ditolak dan dikembalikan ke admin untuk plotting' });
  } catch (error) {
    await connection.rollback();
    console.error('[mobileTasks/rejectTask]', error.message);
    return res.status(500).json({ message: 'Gagal menolak tugas' });
  } finally {
    connection.release();
  }
};

export const listScheduleNotices = async (req, res) => {
  const employeeId = req.user?.id;
  const todayKey = todayDateStringJakarta();

  try {
    const [rows] = await cleanoxPool.query(
      `SELECT
        e.id,
        e.transaction_id,
        e.assignment_id,
        e.event_type,
        e.old_service_date,
        e.new_service_date,
        e.message,
        e.created_at,
        t.transaction_no,
        t.customer_name
       FROM tr_worker_task_events e
       INNER JOIN tr_transactions t ON t.id = e.transaction_id
       WHERE e.employee_id = ?
         AND e.dismissed_at IS NULL
         AND (
           (e.event_type = 'reschedule' AND (
             DATE(e.new_service_date) >= ?
             OR e.created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)
           ))
           OR (e.event_type = 'cancel' AND e.created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY))
         )
       ORDER BY e.created_at DESC
       LIMIT 20`,
      [employeeId, todayKey]
    );

    const notices = rows.map((row) => ({
      id: row.id,
      event_type: row.event_type,
      title: row.event_type === 'cancel' ? 'Task dibatalkan' : 'Jadwal dipindah',
      description: row.message || `${row.transaction_no || ''} • ${row.customer_name || ''}`.trim(),
      old_service_date: row.old_service_date,
      new_service_date: row.new_service_date,
      created_at: row.created_at,
      transaction_id: row.transaction_id,
      assignment_id: row.assignment_id,
      transaction_no: row.transaction_no,
      customer_name: row.customer_name,
      to: row.event_type === 'cancel' ? '/mobile-worker/riwayat' : '/mobile-worker/tasks',
    }));

    return res.json({ notices });
  } catch (error) {
    console.error('[mobileTasks/listScheduleNotices]', error.message);
    return res.status(500).json({ message: 'Gagal mengambil notifikasi jadwal' });
  }
};

export const dismissScheduleNotice = async (req, res) => {
  const employeeId = req.user?.id;
  const noticeId = Number(req.params.noticeId);

  if (!noticeId) {
    return res.status(400).json({ message: 'ID notifikasi tidak valid' });
  }

  try {
    const [result] = await cleanoxPool.query(
      `UPDATE tr_worker_task_events
       SET dismissed_at = NOW()
       WHERE id = ? AND employee_id = ? AND dismissed_at IS NULL`,
      [noticeId, employeeId]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'Notifikasi tidak ditemukan atau sudah ditutup' });
    }

    return res.json({ message: 'Notifikasi ditutup' });
  } catch (error) {
    console.error('[mobileTasks/dismissScheduleNotice]', error.message);
    return res.status(500).json({ message: 'Gagal menutup notifikasi' });
  }
};

async function loadTakehomeTransactionForMobile(transactionId, connection = cleanoxPool) {
  const [[tx]] = await connection.query(
    `SELECT
      t.id AS transaction_id,
      t.transaction_no,
      t.customer_name,
      t.customer_phone,
      t.customer_address,
      t.service_date,
      t.total_people,
      t.status AS transaction_status,
      t.notes AS transaction_notes,
      t.service_mode
     FROM tr_transactions t
     WHERE t.id = ?
       AND t.service_mode = 'take_home'
       AND COALESCE(t.is_history_entry, 0) = 0
     LIMIT 1`,
    [transactionId]
  );
  return tx || null;
}

async function buildTakehomeTaskResponse(tx, assignmentRow, employeeId) {
  const txId = Number(tx.transaction_id);
  const [assignmentRows] = await cleanoxPool.query(
    `SELECT * FROM tr_worker_assignments WHERE transaction_id = ?`,
    [txId]
  );
  const units = await loadTakehomeUnits(cleanoxPool, txId);
  const shared = await buildSharedContextForRow({
    transaction_id: txId,
    ...assignmentRow,
    service_mode: 'take_home',
  });
  const hasSurvey = Boolean(shared?.survey?.hasSurvey);
  const derived = deriveTakehomeMobileStatus({
    transaction: tx,
    assignments: assignmentRows,
    units,
    hasSurvey,
  });
  const started = hasTakehomeStarted({
    transaction: tx,
    assignments: assignmentRows,
    units,
  });
  const row = {
    ...(assignmentRow || {}),
    id: assignmentRow?.id ?? null,
    assignment_status: derived,
    transaction_id: txId,
    transaction_no: tx.transaction_no,
    customer_name: tx.customer_name,
    customer_phone: tx.customer_phone,
    customer_address: tx.customer_address,
    service_date: tx.service_date,
    total_people: tx.total_people,
    transaction_status: tx.transaction_status,
    transaction_notes: tx.transaction_notes,
    service_mode: 'take_home',
    employee_id: employeeId,
  };
  const photosMap = assignmentRow?.id
    ? await listAssignmentPhotos([assignmentRow.id])
    : new Map();
  const customerPhotosMap = await listCustomerPhotosByTransactionIds([txId]);
  const serviceLabelMap = await buildServiceLabelMap([txId]);
  return mapTaskRow(
    row,
    assignmentRow?.id ? photosMap.get(Number(assignmentRow.id)) || [] : [],
    customerPhotosMap.get(txId) || [],
    units,
    serviceLabelMap.get(txId) || null,
    shared,
    null,
    {
      statusOverride: derived,
      canAmbil: derived === 'In_Schedule' && !started,
      taskKind: 'take_home',
    }
  );
}

export const ambilTakehomeTask = async (req, res) => {
  const employeeId = req.user?.id;
  const employeeName = req.user?.name || `Pekerja #${employeeId}`;
  const transactionId = Number(req.params.transactionId);

  if (!transactionId) {
    return res.status(400).json({ message: 'ID transaksi tidak valid' });
  }

  const connection = await cleanoxPool.getConnection();
  try {
    await connection.beginTransaction();

    const tx = await loadTakehomeTransactionForMobile(transactionId, connection);
    if (!tx) {
      await connection.rollback();
      return res.status(404).json({ message: 'Order take-home tidak ditemukan' });
    }
    if (String(tx.transaction_status) === 'Cancelled') {
      await connection.rollback();
      return res.status(409).json({ message: 'Order take-home sudah dibatalkan' });
    }
    if (String(tx.transaction_status) === 'Completed') {
      await connection.rollback();
      return res.status(409).json({ message: 'Order take-home sudah selesai' });
    }

    const [assignmentRows] = await connection.query(
      `SELECT * FROM tr_worker_assignments WHERE transaction_id = ? FOR UPDATE`,
      [transactionId]
    );
    const alreadyStarted = hasTakehomeStarted({
      transaction: tx,
      assignments: assignmentRows,
      units: await loadTakehomeUnits(connection, transactionId),
    });

    const participation = await ensureTakehomeParticipation(connection, {
      transactionId,
      employeeId,
      employeeName,
      preferStatus: 'On_Progress',
    });

    if (!alreadyStarted) {
      await createPosTracking(
        connection,
        transactionId,
        'In_Progress',
        'Task On Progress',
        `${participation.employee_name || employeeName} mengambil order take-home untuk ${tx.customer_name}`,
        employeeId
      );
      await cascadePeersToOnProgress(connection, transactionId, participation.id);
      await syncTransactionStatusFromAssignments(connection, transactionId);
    }

    await connection.commit();

    const task = await buildTakehomeTaskResponse(tx, participation, employeeId);
    return res.json({
      message: alreadyStarted
        ? 'Order sudah berjalan — Anda bergabung On Progress'
        : 'Order diambil — On Progress',
      task,
    });
  } catch (error) {
    await connection.rollback();
    console.error('[mobileTasks/ambilTakehomeTask]', error.message);
    return res.status(500).json({ message: 'Gagal mengambil order take-home' });
  } finally {
    connection.release();
  }
};

export const advanceTakehomeStageByTransaction = async (req, res) => {
  const employeeId = req.user?.id;
  const employeeName = req.user?.name || `Pekerja #${employeeId}`;
  const transactionId = Number(req.params.transactionId);
  const stage = String(req.params.stage || '').trim();

  if (!transactionId) {
    return res.status(400).json({ message: 'ID transaksi tidak valid' });
  }
  if (!isValidTakehomeStage(stage)) {
    return res.status(400).json({ message: 'Stage take-home tidak valid' });
  }
  if (!req.file) {
    return res.status(400).json({ message: 'Foto stage wajib diambil' });
  }

  const connection = await cleanoxPool.getConnection();
  try {
    await connection.beginTransaction();

    const tx = await loadTakehomeTransactionForMobile(transactionId, connection);
    if (!tx) {
      await connection.rollback();
      return res.status(404).json({ message: 'Order take-home tidak ditemukan' });
    }

    const [assignmentRows] = await connection.query(
      `SELECT * FROM tr_worker_assignments WHERE transaction_id = ? FOR UPDATE`,
      [transactionId]
    );
    const started = hasTakehomeStarted({
      transaction: tx,
      assignments: assignmentRows,
      units: await loadTakehomeUnits(connection, transactionId),
    });
    if (!started) {
      await connection.rollback();
      return res.status(409).json({ message: 'Ambil order terlebih dahulu sebelum mengisi stage' });
    }

    const participation = await ensureTakehomeParticipation(connection, {
      transactionId,
      employeeId,
      employeeName,
      preferStatus: 'On_Progress',
    });

    const { error, unit } = await saveTakehomeUnitStage(connection, {
      transactionId,
      stage,
      body: req.body,
      file: req.file,
      employeeId,
      employeeName: participation.employee_name || employeeName,
    });
    if (error) {
      await connection.rollback();
      return res.status(400).json({ message: error });
    }

    await createPosTracking(
      connection,
      transactionId,
      'In_Progress',
      `Take Home: ${TAKEHOME_STAGE_LABELS[stage]}`,
      `${participation.employee_name || employeeName} menyelesaikan stage ${TAKEHOME_STAGE_LABELS[stage]} (${unit.label}) untuk ${tx.customer_name}`,
      employeeId
    );

    await connection.commit();

    const task = await buildTakehomeTaskResponse(tx, participation, employeeId);
    return res.json({
      message: `Stage ${TAKEHOME_STAGE_LABELS[stage]} tersimpan`,
      takehome_units: task.takehome_units,
      evidence: task.evidence,
      task,
    });
  } catch (error) {
    await connection.rollback();
    console.error('[mobileTasks/advanceTakehomeStageByTransaction]', error.message);
    return res.status(500).json({ message: 'Gagal menyimpan stage take-home' });
  } finally {
    connection.release();
  }
};

export const submitTakehomeSurveyByTransaction = async (req, res) => {
  const employeeId = req.user?.id;
  const employeeName = req.user?.name || `Pekerja #${employeeId}`;
  const transactionId = Number(req.params.transactionId);
  const layananList = normalizeLayananList(req.body?.layanan);
  const csatScore = Number(req.body?.csat_score ?? req.body?.overall ?? req.body?.rating);
  const npsScore = Number(req.body?.nps_score);
  const tagsList = normalizeTagsList(req.body?.tags);
  const feedbackText = normalizeFeedbackText(req.body?.feedback_text ?? req.body?.note);
  const csatLabel = csatLabelFromScore(csatScore);
  const npsCategory = npsCategoryFromScore(npsScore);

  if (!transactionId) {
    return res.status(400).json({ message: 'ID transaksi tidak valid' });
  }
  if (layananList.length === 0) {
    return res.status(400).json({ message: 'Pilih minimal satu layanan' });
  }
  if (!Number.isInteger(csatScore) || csatScore < 1 || csatScore > 5 || !csatLabel) {
    return res.status(400).json({ message: 'Skor CSAT wajib diisi (1–5)' });
  }
  if (!Number.isInteger(npsScore) || npsScore < 0 || npsScore > 10 || !npsCategory) {
    return res.status(400).json({ message: 'Skor NPS wajib diisi (0–10)' });
  }

  const connection = await cleanoxPool.getConnection();
  try {
    await connection.beginTransaction();

    const tx = await loadTakehomeTransactionForMobile(transactionId, connection);
    if (!tx) {
      await connection.rollback();
      return res.status(404).json({ message: 'Order take-home tidak ditemukan' });
    }

    const [assignmentRows] = await connection.query(
      `SELECT * FROM tr_worker_assignments WHERE transaction_id = ? FOR UPDATE`,
      [transactionId]
    );
    const units = await loadTakehomeUnits(connection, transactionId);
    if (
      !hasTakehomeStarted({ transaction: tx, assignments: assignmentRows, units })
    ) {
      await connection.rollback();
      return res.status(409).json({ message: 'Ambil order terlebih dahulu sebelum survey' });
    }
    if (!areAllUnitsComplete(units)) {
      await connection.rollback();
      return res.status(400).json({
        message: 'Lengkapi semua stage take-home (sampai Pengantaran) sebelum mengisi survey',
      });
    }

    const participation = await ensureTakehomeParticipation(connection, {
      transactionId,
      employeeId,
      employeeName,
      preferStatus: 'On_Progress',
    });

    const surveyAnswers = {
      source: 'app',
      layanan: joinSurveyList(layananList),
      csat_score: csatScore,
      csat_label: csatLabel,
      nps_score: npsScore,
      nps_category: npsCategory,
      feedback_tags: joinSurveyList(tagsList),
      feedback_text: feedbackText,
    };

    await connection.query(
      `UPDATE tr_worker_assignments
       SET survey_rating = ?,
           survey_note = ?,
           survey_answers = ?,
           survey_at = NOW(),
           updated_at = NOW()
       WHERE id = ?`,
      [csatScore, feedbackText, JSON.stringify(surveyAnswers), participation.id]
    );

    await connection.commit();

    try {
      await upsertCleanoxSatisfactionByNota({
        no_nota: tx.transaction_no,
        nama: tx.customer_name || null,
        csat_score: csatScore,
        csat_label: csatLabel,
        nps_score: npsScore,
        nps_category: npsCategory,
        feedback_tags: surveyAnswers.feedback_tags,
        feedback_text: feedbackText,
        layanan: surveyAnswers.layanan,
        user_agent: 'mobile-worker',
        ip_address: null,
      });
    } catch (syncErr) {
      console.error(
        '[mobileTasks/submitTakehomeSurveyByTransaction] CSAT sync failed:',
        syncErr.message
      );
    }

    const task = await buildTakehomeTaskResponse(tx, participation, employeeId);
    return res.json({
      message: 'Survey kepuasan tersimpan',
      survey_rating: csatScore,
      survey_answers: surveyAnswers,
      evidence: task.evidence,
      task,
    });
  } catch (error) {
    await connection.rollback();
    console.error('[mobileTasks/submitTakehomeSurveyByTransaction]', error.message);
    return res.status(500).json({ message: 'Gagal menyimpan survey' });
  } finally {
    connection.release();
  }
};

export const submitTakehomeSurveyExternalByTransaction = async (req, res) => {
  const employeeId = req.user?.id;
  const employeeName = req.user?.name || `Pekerja #${employeeId}`;
  const transactionId = Number(req.params.transactionId);

  if (!transactionId) {
    return res.status(400).json({ message: 'ID transaksi tidak valid' });
  }

  const connection = await cleanoxPool.getConnection();
  try {
    await connection.beginTransaction();

    const tx = await loadTakehomeTransactionForMobile(transactionId, connection);
    if (!tx) {
      await connection.rollback();
      return res.status(404).json({ message: 'Order take-home tidak ditemukan' });
    }

    const [assignmentRows] = await connection.query(
      `SELECT * FROM tr_worker_assignments WHERE transaction_id = ? FOR UPDATE`,
      [transactionId]
    );
    const units = await loadTakehomeUnits(connection, transactionId);
    if (
      !hasTakehomeStarted({ transaction: tx, assignments: assignmentRows, units })
    ) {
      await connection.rollback();
      return res.status(409).json({ message: 'Ambil order terlebih dahulu sebelum survey' });
    }
    if (!areAllUnitsComplete(units)) {
      await connection.rollback();
      return res.status(400).json({
        message: 'Lengkapi semua stage take-home (sampai Pengantaran) sebelum menandai survey eksternal',
      });
    }

    const participation = await ensureTakehomeParticipation(connection, {
      transactionId,
      employeeId,
      employeeName,
      preferStatus: 'On_Progress',
    });

    const surveyAnswers = { source: 'external' };
    await connection.query(
      `UPDATE tr_worker_assignments
       SET survey_rating = NULL,
           survey_note = NULL,
           survey_answers = ?,
           survey_at = NOW(),
           updated_at = NOW()
       WHERE id = ?`,
      [JSON.stringify(surveyAnswers), participation.id]
    );

    await connection.commit();
    const task = await buildTakehomeTaskResponse(tx, participation, employeeId);
    return res.json({
      message: 'Survey eksternal ditandai lengkap',
      evidence: task.evidence,
      task,
    });
  } catch (error) {
    await connection.rollback();
    console.error('[mobileTasks/submitTakehomeSurveyExternalByTransaction]', error.message);
    return res.status(500).json({ message: 'Gagal menandai survey eksternal' });
  } finally {
    connection.release();
  }
};

export const completeTakehomeTaskByTransaction = async (req, res) => {
  const employeeId = req.user?.id;
  const employeeName = req.user?.name || `Pekerja #${employeeId}`;
  const transactionId = Number(req.params.transactionId);

  if (!transactionId) {
    return res.status(400).json({ message: 'ID transaksi tidak valid' });
  }

  const connection = await cleanoxPool.getConnection();
  try {
    await connection.beginTransaction();

    const tx = await loadTakehomeTransactionForMobile(transactionId, connection);
    if (!tx) {
      await connection.rollback();
      return res.status(404).json({ message: 'Order take-home tidak ditemukan' });
    }

    const [assignmentRows] = await connection.query(
      `SELECT * FROM tr_worker_assignments WHERE transaction_id = ? FOR UPDATE`,
      [transactionId]
    );
    const units = await loadTakehomeUnits(connection, transactionId);
    if (
      !hasTakehomeStarted({ transaction: tx, assignments: assignmentRows, units })
    ) {
      await connection.rollback();
      return res.status(409).json({ message: 'Ambil order terlebih dahulu sebelum menyelesaikan' });
    }

    const participation = await ensureTakehomeParticipation(connection, {
      transactionId,
      employeeId,
      employeeName,
      preferStatus: 'On_Progress',
    });

    const shared = await buildSharedContextForRow({
      ...participation,
      transaction_id: transactionId,
      service_mode: 'take_home',
    });
    const evidence = mapEvidence(participation, [], units, shared);
    if (!evidence.can_complete) {
      await connection.rollback();
      const missing = [];
      if (!evidence.has_takehome_complete) missing.push('semua stage take-home');
      if (!evidence.has_survey) missing.push('survey kepuasan');
      return res.status(400).json({
        message: `Lengkapi dulu ${missing.join(', ')} sebelum menyelesaikan tugas`,
      });
    }

    await connection.query(
      `UPDATE tr_worker_assignments
       SET assignment_status = 'Done',
           completed_at = NOW(),
           updated_at = NOW()
       WHERE id = ?`,
      [participation.id]
    );

    await cascadePeersToDone(connection, transactionId, participation.id);
    await createPosTracking(
      connection,
      transactionId,
      'Completed',
      'Task Done',
      `${participation.employee_name || employeeName} menyelesaikan order take-home untuk ${tx.customer_name}`,
      employeeId
    );
    await syncTransactionStatusFromAssignments(connection, transactionId);

    await connection.commit();
    return res.json({ message: 'Order take-home selesai' });
  } catch (error) {
    await connection.rollback();
    console.error('[mobileTasks/completeTakehomeTaskByTransaction]', error.message);
    return res.status(500).json({ message: 'Gagal menyelesaikan order take-home' });
  } finally {
    connection.release();
  }
};

const CALENDAR_STATUSES = ['Assigned', 'In_Schedule', 'On_Progress', 'Done'];

export const getMyCalendar = async (req, res) => {
  const employeeId = Number(req.user?.id);
  const month = String(req.query.month || '').trim();

  if (!month || !/^\d{4}-\d{2}$/.test(month)) {
    return res.status(400).json({ message: 'Parameter month wajib (YYYY-MM)' });
  }

  const [yearStr, monthStr] = month.split('-');
  const year = Number(yearStr);
  const monthNum = Number(monthStr);
  if (!year || monthNum < 1 || monthNum > 12) {
    return res.status(400).json({ message: 'Parameter month tidak valid' });
  }

  const dateStart = `${month}-01`;
  const lastDay = new Date(year, monthNum, 0).getDate();
  const dateEnd = `${month}-${String(lastDay).padStart(2, '0')}`;

  try {
    const [companyWorkers] = await aloraPool.query(
      `SELECT employee_id
       FROM mst_employee
       WHERE company_id = 3
         AND exit_date IS NULL`
    );
    const employeeIds = companyWorkers
      .map((row) => Number(row.employee_id))
      .filter((id) => Number.isFinite(id) && id > 0);

    if (employeeIds.length === 0) {
      return res.json({
        month,
        date_start: dateStart,
        date_end: dateEnd,
        days: {},
        jobs: [],
      });
    }

    const [rows] = await cleanoxPool.query(
      `SELECT
        a.id AS assignment_id,
        a.employee_id,
        a.employee_name,
        a.assignment_status,
        a.transaction_id,
        t.transaction_no,
        t.customer_name,
        t.customer_address,
        t.service_date,
        t.status AS transaction_status
       FROM tr_worker_assignments a
       INNER JOIN tr_transactions t ON t.id = a.transaction_id
       WHERE a.employee_id IN (${employeeIds.map(() => '?').join(',')})
         AND a.assignment_status IN (?)
         AND COALESCE(t.service_mode, 'home_service') <> 'take_home'
         AND DATE(t.service_date) BETWEEN ? AND ?
       ORDER BY t.service_date ASC, t.id ASC, a.id ASC`,
      [...employeeIds, CALENDAR_STATUSES, dateStart, dateEnd]
    );

    const jobsMap = new Map();

    for (const row of rows) {
      const txId = Number(row.transaction_id);
      if (!jobsMap.has(txId)) {
        jobsMap.set(txId, {
          job_kind: 'pos',
          transaction_id: txId,
          agenda_id: null,
          content_type: null,
          agenda_status: null,
          day_label: null,
          agenda_time: null,
          transaction_no: row.transaction_no,
          customer_name: row.customer_name,
          customer_address: row.customer_address || null,
          service_date: row.service_date,
          service_date_key: formatServiceDateKey(row.service_date),
          service_date_keys: [formatServiceDateKey(row.service_date)].filter(Boolean),
          transaction_status: row.transaction_status,
          service_mode: 'home_service',
          workers: [],
          is_mine: false,
          my_assignment_id: null,
          my_assignment_status: null,
        });
      }

      const job = jobsMap.get(txId);
      const workerEmployeeId = Number(row.employee_id);
      const already = job.workers.some((w) => Number(w.employee_id) === workerEmployeeId);
      if (!already) {
        job.workers.push({
          employee_id: workerEmployeeId,
          employee_name: row.employee_name || `Pekerja #${workerEmployeeId}`,
          assignment_id: Number(row.assignment_id),
          assignment_status: row.assignment_status,
        });
      }

      if (Number.isFinite(employeeId) && workerEmployeeId === employeeId) {
        job.is_mine = true;
        job.my_assignment_id = Number(row.assignment_id);
        job.my_assignment_status = row.assignment_status;
      }
    }

    const [takehomeCalendarRows] = await cleanoxPool.query(
      `SELECT
        t.id AS transaction_id,
        t.transaction_no,
        t.customer_name,
        t.customer_address,
        t.service_date,
        t.status AS transaction_status,
        t.service_mode
       FROM tr_transactions t
       WHERE t.service_mode = 'take_home'
         AND COALESCE(t.is_history_entry, 0) = 0
         AND t.status <> 'Cancelled'
         AND DATE(t.service_date) BETWEEN ? AND ?
       ORDER BY t.service_date ASC, t.id ASC`,
      [dateStart, dateEnd]
    );

    for (const row of takehomeCalendarRows || []) {
      const txId = Number(row.transaction_id);
      if (jobsMap.has(txId)) continue;
      jobsMap.set(txId, {
        job_kind: 'pos',
        transaction_id: txId,
        agenda_id: null,
        content_type: null,
        agenda_status: null,
        day_label: null,
        agenda_time: null,
        transaction_no: row.transaction_no,
        customer_name: row.customer_name,
        customer_address: row.customer_address || null,
        service_date: row.service_date,
        service_date_key: formatServiceDateKey(row.service_date),
        service_date_keys: [formatServiceDateKey(row.service_date)].filter(Boolean),
        transaction_status: row.transaction_status,
        service_mode: 'take_home',
        workers: [],
        is_mine: true,
        my_assignment_id: null,
        my_assignment_status: null,
      });
    }

    const placeholders = employeeIds.map(() => '?').join(',');
    const [agendaRows] = await cleanoxPool.query(
      `SELECT
         a.id AS agenda_id,
         a.name,
         a.location,
         a.start_date,
         a.end_date,
         a.agenda_time,
         a.day_label,
         a.content_type,
         a.status AS agenda_status,
         w.id AS assignment_id,
         w.employee_id,
         w.employee_name,
         w.assignment_status
       FROM tr_agendas a
       INNER JOIN tr_agenda_workers w ON w.agenda_id = a.id
       WHERE a.status IN ('scheduled', 'completed')
         AND w.employee_id IN (${placeholders})
         AND a.start_date <= ?
         AND a.end_date >= ?
       ORDER BY a.start_date ASC, a.id ASC, w.id ASC`,
      [...employeeIds, dateEnd, dateStart]
    );

    const agendaMap = new Map();
    const resolvedStatusByAgendaId = new Map();

    for (const row of agendaRows || []) {
      const agendaId = Number(row.agenda_id);
      if (!Number.isFinite(agendaId) || agendaId <= 0) continue;

      if (!resolvedStatusByAgendaId.has(agendaId)) {
        const nextStatus = await resolveAgendaCompletion(cleanoxPool, agendaId);
        resolvedStatusByAgendaId.set(
          agendaId,
          nextStatus || String(row.agenda_status || 'scheduled')
        );
      }

      if (!agendaMap.has(agendaId)) {
        const startKey = toDateKey(row.start_date);
        const endKey = toDateKey(row.end_date) || startKey;
        const dateKeys = eachDateKeyInclusive(startKey, endKey).filter(
          (key) => key >= dateStart && key <= dateEnd
        );
        agendaMap.set(agendaId, {
          job_kind: 'agenda',
          transaction_id: null,
          agenda_id: agendaId,
          content_type: row.content_type || null,
          agenda_status: resolvedStatusByAgendaId.get(agendaId),
          day_label: row.day_label || null,
          agenda_time: formatAgendaTime(row.agenda_time),
          transaction_no: `AGD-${agendaId}`,
          customer_name: row.name || 'Agenda',
          customer_address: row.location || null,
          service_date: row.start_date,
          service_date_key: startKey,
          service_date_keys: dateKeys,
          transaction_status: null,
          workers: [],
          is_mine: false,
          my_assignment_id: null,
          my_assignment_status: null,
        });
      }

      const job = agendaMap.get(agendaId);

      const workerEmployeeId = Number(row.employee_id);
      const already = job.workers.some((w) => Number(w.employee_id) === workerEmployeeId);
      if (!already) {
        job.workers.push({
          employee_id: workerEmployeeId,
          employee_name: row.employee_name || `Pekerja #${workerEmployeeId}`,
          assignment_id: Number(row.assignment_id),
          assignment_status: row.assignment_status,
        });
      }

      if (Number.isFinite(employeeId) && workerEmployeeId === employeeId) {
        job.is_mine = true;
        job.my_assignment_id = Number(row.assignment_id);
        job.my_assignment_status = row.assignment_status;
      }
    }

    const jobs = [...jobsMap.values(), ...agendaMap.values()];
    const days = {};
    for (const job of jobs) {
      const keys =
        Array.isArray(job.service_date_keys) && job.service_date_keys.length > 0
          ? job.service_date_keys
          : job.service_date_key
            ? [job.service_date_key]
            : [];
      for (const serviceDateKey of keys) {
        if (!serviceDateKey) continue;
        if (!days[serviceDateKey]) days[serviceDateKey] = { jobs: [] };
        days[serviceDateKey].jobs.push(job);
      }
    }

    return res.json({
      month,
      date_start: dateStart,
      date_end: dateEnd,
      days,
      jobs,
    });
  } catch (error) {
    console.error('[mobileTasks/getMyCalendar]', error.message);
    return res.status(500).json({ message: 'Gagal mengambil kalender jadwal' });
  }
};

export { BUSY_STATUSES } from '../../shared/utils/posWorkerBusy.js';
