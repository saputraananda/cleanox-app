import { academyPool, aloraPool as mainPool } from '../../../shared/db/cleanox.js';
import {
  addDays,
  buildSubskillProgress,
  dayAverage,
  isValidDate,
  ojtPhase,
  scorableDates,
  summarizeCriterion,
  validateDayScores,
  validatePhotoAdd,
  validatePhotoRemoval,
} from '../utils/academyOjt.js';
import { validateMentorScores } from '../utils/academyMentor.js';
import { OJT_UPLOAD_PUBLIC_PATH, deleteOjtPhotoFile, saveOjtPhotoBuffers } from '../utils/academyUpload.js';
import { recalcParticipant } from './academy.controller.js';

const pool = (sql, params) => academyPool.query(sql, params);

async function getToday() {
  const [[row]] = await pool('SELECT CURDATE() AS today');
  return row.today;
}

async function getNames(employeeIds) {
  if (!employeeIds.length) return new Map();
  const [rows] = await mainPool.query('SELECT employee_id, full_name FROM mst_employee WHERE employee_id IN (?)', [
    [...new Set(employeeIds)],
  ]);
  return new Map(rows.map((r) => [r.employee_id, r.full_name]));
}

const fail = (res, status, message) => res.status(status).json({ success: false, message });

// ─── Penilaian mentor ─────────────────────────────────────────────────────

/** Peserta di batch yang mentornya karyawan ini (kolom employee_id, bukan vendor). Kosong kalau bukan mentornya. */
async function findMentoredParticipant(runQuery, participantId, employeeId, lock = false) {
  const [[participant]] = await runQuery(
    `SELECT p.id, p.batch_id, p.employee_id, p.status, t.name AS training_name, b.start_at <= NOW() AS started
     FROM tr_participant p
     JOIN tr_training_batch b ON b.id = p.batch_id
     JOIN mst_training t ON t.id = b.training_id
     WHERE p.id = ? AND b.status = 'SCHEDULED'
       AND EXISTS (SELECT 1 FROM tr_batch_mentor m WHERE m.batch_id = b.id AND m.employee_id = ?)
     ${lock ? 'FOR UPDATE' : ''}`,
    [participantId, employeeId]
  );
  return participant ?? null;
}

/** Indikator mentor milik peserta: Praktik dari topik yang di-assign, Sikap untuk semua. Sama dengan backend-superapp. */
async function getParticipantIndicators(runQuery, participantId) {
  const [indicators] = await runQuery(
    `SELECT i.id, i.category, i.indicator_text, COALESCE(tp.name, 'Sikap') AS topic_name
     FROM tr_participant p
     JOIN tr_training_batch b ON b.id = p.batch_id
     JOIN mst_mentor_indicator i ON i.version_id = b.version_id
     LEFT JOIN mst_training_topic tp ON tp.id = i.topic_id
     WHERE p.id = ?
       AND (i.category = 'SIKAP' OR i.topic_id IN (SELECT topic_id FROM tr_participant_topic WHERE participant_id = p.id))
     ORDER BY i.category, i.sort_order, i.id`,
    [participantId]
  );
  return indicators;
}

/** Training (batch) yang dimentori karyawan ini, sebelum maupun sesudah jam mulai. */
export const listMentoring = async (req, res) => {
  try {
    const [rows] = await pool(
      `SELECT b.id, t.name AS training_name, b.start_at, b.start_at <= NOW() AS started,
              (SELECT COUNT(*) FROM tr_participant p WHERE p.batch_id = b.id) AS participant_count
       FROM tr_training_batch b
       JOIN mst_training t ON t.id = b.training_id
       WHERE b.status = 'SCHEDULED'
         AND EXISTS (SELECT 1 FROM tr_batch_mentor m WHERE m.batch_id = b.id AND m.employee_id = ?)
       ORDER BY b.start_at DESC, b.id DESC`,
      [req.user.employee_id]
    );
    res.json({
      success: true,
      data: rows.map((r) => ({
        id: r.id,
        training_name: r.training_name,
        start_at: r.start_at,
        started: Boolean(r.started),
        participant_count: r.participant_count,
      })),
    });
  } catch (err) {
    console.error('listMentoring error:', err);
    fail(res, 500, 'Gagal memuat daftar penilaian mentor');
  }
};

/** Peserta satu batch milik mentor ini. Peserta yang tidak hadir ikut tampil, tetapi tidak bisa dinilai. */
export const listMentoringParticipants = async (req, res) => {
  try {
    const [[batch]] = await pool(
      `SELECT b.id, b.start_at, b.start_at <= NOW() AS started, t.name AS training_name
       FROM tr_training_batch b
       JOIN mst_training t ON t.id = b.training_id
       WHERE b.id = ? AND b.status = 'SCHEDULED'
         AND EXISTS (SELECT 1 FROM tr_batch_mentor m WHERE m.batch_id = b.id AND m.employee_id = ?)`,
      [req.params.batchId, req.user.employee_id]
    );
    if (!batch) return fail(res, 404, 'Training tidak ditemukan');

    const [rows] = await pool(
      `SELECT p.id, p.employee_id, p.status,
              (SELECT COUNT(*) FROM mst_mentor_indicator i
                 WHERE i.version_id = b.version_id
                   AND (i.category = 'SIKAP' OR i.topic_id IN (SELECT topic_id FROM tr_participant_topic pt WHERE pt.participant_id = p.id))
              ) AS indicator_count,
              (SELECT COUNT(*) FROM tr_mentor_score s
                 JOIN mst_mentor_indicator i ON i.id = s.indicator_id
                 WHERE s.participant_id = p.id
                   AND (i.category = 'SIKAP' OR i.topic_id IN (SELECT topic_id FROM tr_participant_topic pt WHERE pt.participant_id = p.id))
              ) AS scored_count
       FROM tr_participant p
       JOIN tr_training_batch b ON b.id = p.batch_id
       WHERE p.batch_id = ?
       ORDER BY p.id`,
      [batch.id]
    );
    const names = await getNames(rows.map((r) => r.employee_id));
    res.json({
      success: true,
      data: {
        training_name: batch.training_name,
        start_at: batch.start_at,
        started: Boolean(batch.started),
        participants: rows.map((r) => ({
          id: r.id,
          full_name: names.get(r.employee_id) ?? 'Karyawan tidak ditemukan',
          absent: r.status === 'ABSENT',
          scored: r.indicator_count > 0 && r.scored_count >= r.indicator_count,
        })),
      },
    });
  } catch (err) {
    console.error('listMentoringParticipants error:', err);
    fail(res, 500, 'Gagal memuat daftar peserta');
  }
};

export const getMentoringForm = async (req, res) => {
  try {
    const participant = await findMentoredParticipant(pool, req.params.participantId, req.user.employee_id);
    if (!participant || !participant.started) return fail(res, 404, 'Peserta tidak ditemukan');

    const indicators = await getParticipantIndicators(pool, participant.id);
    const [scores] = await pool('SELECT indicator_id, score FROM tr_mentor_score WHERE participant_id = ?', [participant.id]);
    const scoreById = new Map(scores.map((s) => [s.indicator_id, s.score]));
    const names = await getNames([participant.employee_id]);
    res.json({
      success: true,
      data: {
        id: participant.id,
        batch_id: participant.batch_id,
        full_name: names.get(participant.employee_id) ?? 'Karyawan tidak ditemukan',
        training_name: participant.training_name,
        absent: participant.status === 'ABSENT',
        indicators: indicators.map((i) => ({ ...i, score: scoreById.get(i.id) ?? null })),
      },
    });
  } catch (err) {
    console.error('getMentoringForm error:', err);
    fail(res, 500, 'Gagal memuat form penilaian');
  }
};

/** Nilai mentor bisa diisi kapan saja setelah batch mulai. Nilai akhir terisi kalau post-test sudah ada. */
export const saveMentoring = async (req, res) => {
  const conn = await academyPool.getConnection();
  const abort = async (status, message) => {
    await conn.rollback();
    fail(res, status, message);
  };

  try {
    await conn.beginTransaction();
    const run = (sql, params) => conn.query(sql, params);
    const participant = await findMentoredParticipant(run, req.params.participantId, req.user.employee_id, true);
    if (!participant) return await abort(404, 'Peserta tidak ditemukan');
    if (!participant.started) return await abort(400, 'Penilaian dibuka saat training dimulai');
    if (participant.status === 'ABSENT') return await abort(400, 'Peserta ditandai tidak hadir');

    const indicators = await getParticipantIndicators(run, participant.id);
    const checked = validateMentorScores(indicators, req.body.scores);
    if (checked.error) return await abort(400, checked.error);

    for (const indicator of indicators) {
      await conn.query(
        `INSERT INTO tr_mentor_score (participant_id, indicator_id, score, created_by) VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE score = VALUES(score)`,
        [participant.id, indicator.id, checked.scores.get(indicator.id), req.user.employee_id]
      );
    }
    await recalcParticipant(conn, participant.id);
    await conn.commit();
    res.json({ success: true, message: 'Tersimpan' });
  } catch (err) {
    await conn.rollback();
    console.error('saveMentoring error:', err);
    fail(res, 500, 'Gagal menyimpan penilaian');
  } finally {
    conn.release();
  }
};

// ─── OJT ──────────────────────────────────────────────────────────────────
// Tiap kriteria dinilai terpisah: hari pertama, hari terakhir, foto, rata-rata, dan kemajuan sendiri.

const endDateOf = (ojt) => addDays(ojt.start_date, ojt.days - 1);

// Foto unggahan cleanox-app ada di server ini; selain itu diunggah lewat Waschen Mobile dan ada di servernya.
const photoUrl = (req, row) =>
  row.photo_path === OJT_UPLOAD_PUBLIC_PATH
    ? `${req.protocol}://${req.get('host')}${row.photo_path}/${encodeURIComponent(row.photo_name)}`
    : `${String(process.env.WASCHEN_MOBILE_PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '')}${row.photo_path}/${encodeURIComponent(row.photo_name)}`;

const photoKey = (criterionId, date) => `${criterionId}|${date}`;

/** Foto OJT per kriteria dan tanggal: Map photoKey ke baris tr_ojt_photo, urut dari yang pertama diunggah. */
async function getPhotosByCriterionDate(runQuery, ojtId) {
  const [rows] = await runQuery(
    'SELECT id, criterion_id, photo_date, photo_path, photo_name, created_at FROM tr_ojt_photo WHERE ojt_id = ? ORDER BY id',
    [ojtId]
  );
  const byKey = new Map();
  for (const row of rows) {
    const key = photoKey(row.criterion_id, row.photo_date);
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(row);
  }
  return byKey;
}

/** Jumlah penilaian yang sudah masuk dan totalnya (2 untuk tiap kriteria: hari pertama dan hari terakhir). */
function assessmentCounts(ojt, subskills, scoreRows) {
  const idsByCriterion = new Map();
  for (const s of subskills) {
    if (!idsByCriterion.has(s.criterion_id)) idsByCriterion.set(s.criterion_id, []);
    idsByCriterion.get(s.criterion_id).push(s.id);
  }
  const dates = scorableDates(ojt.start_date, ojt.days);
  let scored = 0;
  for (const ids of idsByCriterion.values()) scored += summarizeCriterion(ids, scoreRows, ...dates).scored_days;
  return { scored_count: scored, total_count: idsByCriterion.size * 2 };
}

/**
 * Satu entri per kriteria dengan nilai, kemajuan, sub-skill, dan dua hari penilaian (hari pertama dan hari terakhir).
 * `subskills` = baris tr_ojt_subskill OJT itu (urut kriteria lalu urutan sub-skill).
 */
function buildCriteria(ojt, subskills, scoreRows, photosByKey, today, toUrl) {
  const [firstDate, lastDate] = scorableDates(ojt.start_date, ojt.days);
  const subskillProgress = new Map(buildSubskillProgress(subskills, scoreRows, firstDate, lastDate).map((c) => [c.id, c.subskills]));
  const byCriterion = new Map();
  for (const s of subskills) {
    if (!byCriterion.has(s.criterion_id)) byCriterion.set(s.criterion_id, { id: s.criterion_id, name: s.criterion_name, items: [] });
    byCriterion.get(s.criterion_id).items.push(s);
  }
  return [...byCriterion.values()].map((c) => {
    const ids = c.items.map((s) => s.id);
    const mine = scoreRows.filter((r) => ids.includes(r.ojt_subskill_id));
    return {
      id: c.id,
      name: c.name,
      ...summarizeCriterion(ids, scoreRows, firstDate, lastDate),
      subskills: subskillProgress.get(c.id),
      days: [firstDate, lastDate].map((date, index) => {
        const rows = mine.filter((r) => r.score_date === date);
        return {
          date,
          kind: index === 0 ? 'FIRST' : 'LAST',
          can_score: date <= today,
          scored: rows.length > 0,
          average: rows.length ? dayAverage(rows.map((r) => r.score)) : null,
          photos: (photosByKey.get(photoKey(c.id, date)) ?? []).map((p) => ({ id: p.id, url: toUrl(p), taken_at: p.created_at })),
          scores: c.items
            .filter((s) => rows.some((r) => r.ojt_subskill_id === s.id))
            .map((s) => ({
              subskill_id: s.id,
              name: s.name,
              criterion_name: s.criterion_name,
              score: rows.find((r) => r.ojt_subskill_id === s.id).score,
            })),
        };
      }),
    };
  });
}

/** OJT yang dipantau karyawan ini. `lock` mengunci baris OJT sampai transaksi selesai. */
async function findObservedOjt(runQuery, ojtId, employeeId, lock = false) {
  const [[ojt]] = await runQuery(
    `SELECT o.id, o.employee_id, o.start_date, o.days, COALESCE(t.name, c.name, 'OJT') AS training_name
     FROM tr_ojt o
     LEFT JOIN tr_participant p ON p.id = o.participant_id
     LEFT JOIN tr_training_batch b ON b.id = p.batch_id
     LEFT JOIN mst_training t ON t.id = b.training_id
     LEFT JOIN tr_ojt_batch obt ON obt.id = o.ojt_batch_id
     LEFT JOIN mst_ojt_criterion c ON c.id = obt.criterion_id
     WHERE o.id = ? AND EXISTS (SELECT 1 FROM tr_ojt_observer ob WHERE ob.ojt_id = o.id AND ob.employee_id = ?)
     ${lock ? 'FOR UPDATE' : ''}`,
    [ojtId, employeeId]
  );
  return ojt ?? null;
}

/** Sub-skill salinan OJT ini, urut kriteria lalu urutan sub-skill. */
const getSubskills = async (runQuery, ojtId) => {
  const [rows] = await runQuery(
    `SELECT id, criterion_id, criterion_name, name FROM tr_ojt_subskill WHERE ojt_id = ? ORDER BY criterion_name, sort_order, id`,
    [ojtId]
  );
  return rows;
};

/** Kriteria harus salah satu kriteria OJT ini. */
async function hasCriterion(runQuery, ojtId, criterionId) {
  const [rows] = await runQuery('SELECT 1 FROM tr_ojt_subskill WHERE ojt_id = ? AND criterion_id = ? LIMIT 1', [ojtId, criterionId]);
  return rows.length > 0;
}

export const listObserving = async (req, res) => {
  try {
    const [ojts] = await pool(
      `SELECT o.id, o.employee_id, o.start_date, o.days, COALESCE(t.name, c.name, 'OJT') AS training_name
       FROM tr_ojt o
       LEFT JOIN tr_participant p ON p.id = o.participant_id
       LEFT JOIN tr_training_batch b ON b.id = p.batch_id
       LEFT JOIN mst_training t ON t.id = b.training_id
       LEFT JOIN tr_ojt_batch obt ON obt.id = o.ojt_batch_id
       LEFT JOIN mst_ojt_criterion c ON c.id = obt.criterion_id
       WHERE EXISTS (SELECT 1 FROM tr_ojt_observer ob WHERE ob.ojt_id = o.id AND ob.employee_id = ?)
       ORDER BY o.start_date DESC, o.id DESC`,
      [req.user.employee_id]
    );
    if (!ojts.length) return res.json({ success: true, data: [] });

    const ids = ojts.map((o) => o.id);
    const [subskills] = await pool('SELECT id, ojt_id, criterion_id FROM tr_ojt_subskill WHERE ojt_id IN (?)', [ids]);
    const [scores] = await pool('SELECT ojt_id, score_date, ojt_subskill_id, score FROM tr_ojt_score WHERE ojt_id IN (?)', [ids]);
    const names = await getNames(ojts.map((o) => o.employee_id));
    const today = await getToday();
    res.json({
      success: true,
      data: ojts.map((o) => {
        const end = endDateOf(o);
        return {
          id: o.id,
          full_name: names.get(o.employee_id) ?? 'Karyawan tidak ditemukan',
          training_name: o.training_name,
          start_date: o.start_date,
          end_date: end,
          days: o.days,
          phase: ojtPhase(o.start_date, end, today),
          ...assessmentCounts(o, subskills.filter((s) => s.ojt_id === o.id), scores.filter((s) => s.ojt_id === o.id)),
        };
      }),
    });
  } catch (err) {
    console.error('listObserving error:', err);
    fail(res, 500, 'Gagal memuat daftar OJT');
  }
};

export const getObservingDetail = async (req, res) => {
  try {
    const ojt = await findObservedOjt(pool, req.params.id, req.user.employee_id);
    if (!ojt) return fail(res, 404, 'OJT tidak ditemukan');

    const subskills = await getSubskills(pool, ojt.id);
    const [scores] = await pool('SELECT score_date, ojt_subskill_id, score FROM tr_ojt_score WHERE ojt_id = ?', [ojt.id]);
    const names = await getNames([ojt.employee_id]);
    const today = await getToday();
    const photosByKey = await getPhotosByCriterionDate(pool, ojt.id);
    res.json({
      success: true,
      data: {
        id: ojt.id,
        full_name: names.get(ojt.employee_id) ?? 'Karyawan tidak ditemukan',
        training_name: ojt.training_name,
        start_date: ojt.start_date,
        end_date: endDateOf(ojt),
        criteria: buildCriteria(ojt, subskills, scores, photosByKey, today, (p) => photoUrl(req, p)),
      },
    });
  } catch (err) {
    console.error('getObservingDetail error:', err);
    fail(res, 500, 'Gagal memuat OJT');
  }
};

/** Hanya hari pertama dan hari terakhir yang dinilai, per kriteria. Satu penilai cukup mewakili satu hari: isian baru menimpa isian sebelumnya. */
export const saveObservingDay = async (req, res) => {
  const date = req.params.date;
  if (!isValidDate(date)) return fail(res, 400, 'Tanggal tidak valid');
  const criterionId = Number(req.params.criterionId);

  const conn = await academyPool.getConnection();
  const abort = async (status, message) => {
    await conn.rollback();
    fail(res, status, message);
  };

  try {
    await conn.beginTransaction();
    const run = (sql, params) => conn.query(sql, params);
    const ojt = await findObservedOjt(run, req.params.id, req.user.employee_id, true);
    if (!ojt) return await abort(404, 'OJT tidak ditemukan');
    const subskills = (await getSubskills(run, ojt.id)).filter((s) => s.criterion_id === criterionId);
    if (!subskills.length) return await abort(404, 'Kriteria tidak ditemukan di OJT ini');
    if (!scorableDates(ojt.start_date, ojt.days).includes(date)) {
      return await abort(400, 'Hanya hari pertama dan hari terakhir yang dinilai');
    }
    const [[{ today }]] = await conn.query('SELECT CURDATE() AS today');
    if (date > today) return await abort(400, 'Tanggal itu belum bisa dinilai');

    const [[{ photoCount }]] = await conn.query(
      'SELECT COUNT(*) AS photoCount FROM tr_ojt_photo WHERE ojt_id = ? AND criterion_id = ? AND photo_date = ?',
      [ojt.id, criterionId, date]
    );
    if (photoCount < 1) return await abort(400, 'Foto hasil minimal 1 sebelum menyimpan nilai');

    const invalid = validateDayScores(subskills.map((s) => s.id), req.body.scores);
    if (invalid) return await abort(400, invalid);

    for (const { subskill_id, score } of req.body.scores) {
      await conn.query(
        `INSERT INTO tr_ojt_score (ojt_id, score_date, ojt_subskill_id, score, assessor_id, created_by) VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE score = VALUES(score), assessor_id = VALUES(assessor_id)`,
        [ojt.id, date, Number(subskill_id), Number(score), req.user.employee_id, req.user.employee_id]
      );
    }
    await conn.commit();
    res.json({ success: true, message: 'Tersimpan' });
  } catch (err) {
    await conn.rollback();
    console.error('saveObservingDay error:', err);
    fail(res, 500, 'Gagal menyimpan penilaian');
  } finally {
    conn.release();
  }
};

/** Tambah foto hasil untuk hari pertama atau hari terakhir satu kriteria. Total foto per kriteria dan hari maksimal 5. Tidak menyentuh nilai. */
export const addObservingPhotos = async (req, res) => {
  const date = req.params.date;
  if (!isValidDate(date)) return fail(res, 400, 'Tanggal tidak valid');
  const criterionId = Number(req.params.criterionId);
  const files = req.files ?? [];

  const conn = await academyPool.getConnection();
  const abort = async (status, message) => {
    await conn.rollback();
    fail(res, status, message);
  };
  let saved = [];

  try {
    await conn.beginTransaction();
    const run = (sql, params) => conn.query(sql, params);
    const ojt = await findObservedOjt(run, req.params.id, req.user.employee_id, true);
    if (!ojt) return await abort(404, 'OJT tidak ditemukan');
    if (!(await hasCriterion(run, ojt.id, criterionId))) return await abort(404, 'Kriteria tidak ditemukan di OJT ini');
    if (!scorableDates(ojt.start_date, ojt.days).includes(date)) {
      return await abort(400, 'Hanya hari pertama dan hari terakhir yang dinilai');
    }
    const [[{ today }]] = await conn.query('SELECT CURDATE() AS today');
    if (date > today) return await abort(400, 'Tanggal itu belum bisa dinilai');

    const [[{ photoCount }]] = await conn.query(
      'SELECT COUNT(*) AS photoCount FROM tr_ojt_photo WHERE ojt_id = ? AND criterion_id = ? AND photo_date = ?',
      [ojt.id, criterionId, date]
    );
    const invalid = validatePhotoAdd(photoCount, files.length);
    if (invalid) return await abort(400, invalid);

    saved = await saveOjtPhotoBuffers(ojt.id, date, files);
    await conn.query(
      'INSERT INTO tr_ojt_photo (ojt_id, criterion_id, photo_date, photo_path, photo_name, taken_by, created_by) VALUES ?',
      [saved.map((s) => [ojt.id, criterionId, date, OJT_UPLOAD_PUBLIC_PATH, s.fileName, req.user.employee_id, req.user.employee_id])]
    );
    await conn.commit();
    res.json({ success: true, message: 'Foto tersimpan' });
  } catch (err) {
    await conn.rollback();
    await Promise.all(saved.map((s) => deleteOjtPhotoFile(s.fileName)));
    console.error('addObservingPhotos error:', err);
    fail(res, 500, 'Gagal menyimpan foto');
  } finally {
    conn.release();
  }
};

/** Hapus satu foto. Hari yang sudah bernilai (pada kriteria itu) tidak boleh kehilangan foto terakhirnya. File dihapus sesudah baris DB. */
export const deleteObservingPhoto = async (req, res) => {
  const date = req.params.date;
  if (!isValidDate(date)) return fail(res, 400, 'Tanggal tidak valid');
  const criterionId = Number(req.params.criterionId);

  const conn = await academyPool.getConnection();
  const abort = async (status, message) => {
    await conn.rollback();
    fail(res, status, message);
  };

  try {
    await conn.beginTransaction();
    const run = (sql, params) => conn.query(sql, params);
    const ojt = await findObservedOjt(run, req.params.id, req.user.employee_id, true);
    if (!ojt) return await abort(404, 'OJT tidak ditemukan');

    const [[photo]] = await conn.query(
      'SELECT id, photo_path, photo_name FROM tr_ojt_photo WHERE id = ? AND ojt_id = ? AND criterion_id = ? AND photo_date = ?',
      [req.params.photoId, ojt.id, criterionId, date]
    );
    if (!photo) return await abort(404, 'Foto tidak ditemukan');

    const [[{ photoCount }]] = await conn.query(
      'SELECT COUNT(*) AS photoCount FROM tr_ojt_photo WHERE ojt_id = ? AND criterion_id = ? AND photo_date = ?',
      [ojt.id, criterionId, date]
    );
    const [[{ scoreCount }]] = await conn.query(
      `SELECT COUNT(*) AS scoreCount FROM tr_ojt_score sc
       JOIN tr_ojt_subskill s ON s.id = sc.ojt_subskill_id
       WHERE sc.ojt_id = ? AND sc.score_date = ? AND s.criterion_id = ?`,
      [ojt.id, date, criterionId]
    );
    const invalid = validatePhotoRemoval(scoreCount > 0, photoCount);
    if (invalid) return await abort(400, invalid);

    await conn.query('DELETE FROM tr_ojt_photo WHERE id = ?', [photo.id]);
    await conn.commit();
    // shortcut: file foto di server aplikasi lain tidak ikut terhapus, bersihkan manual bila ruang disk jadi masalah.
    if (photo.photo_path === OJT_UPLOAD_PUBLIC_PATH) await deleteOjtPhotoFile(photo.photo_name);
    res.json({ success: true, message: 'Foto dihapus' });
  } catch (err) {
    await conn.rollback();
    console.error('deleteObservingPhoto error:', err);
    fail(res, 500, 'Gagal menghapus foto');
  } finally {
    conn.release();
  }
};

/** OJT milik karyawan yang login: per kriteria beserta nilai, kemajuan, dan rincian hari yang sudah dinilai. */
export const getMyOjt = async (req, res) => {
  try {
    const [ojts] = await pool(
      `SELECT o.id, o.start_date, o.days, COALESCE(t.name, c.name, 'OJT') AS training_name
       FROM tr_ojt o
       LEFT JOIN tr_participant p ON p.id = o.participant_id
       LEFT JOIN tr_training_batch b ON b.id = p.batch_id
       LEFT JOIN mst_training t ON t.id = b.training_id
       LEFT JOIN tr_ojt_batch obt ON obt.id = o.ojt_batch_id
       LEFT JOIN mst_ojt_criterion c ON c.id = obt.criterion_id
       WHERE o.employee_id = ?
       ORDER BY o.start_date DESC, o.id DESC`,
      [req.user.employee_id]
    );
    const today = await getToday();
    const data = [];
    for (const ojt of ojts) {
      const subskills = await getSubskills(pool, ojt.id);
      const [scores] = await pool('SELECT score_date, ojt_subskill_id, score FROM tr_ojt_score WHERE ojt_id = ?', [ojt.id]);
      const end = endDateOf(ojt);
      const photosByKey = await getPhotosByCriterionDate(pool, ojt.id);
      data.push({
        id: ojt.id,
        training_name: ojt.training_name,
        start_date: ojt.start_date,
        end_date: end,
        days: ojt.days,
        phase: ojtPhase(ojt.start_date, end, today),
        ...assessmentCounts(ojt, subskills, scores),
        criteria: buildCriteria(ojt, subskills, scores, photosByKey, today, (p) => photoUrl(req, p)).map((c) => ({
          ...c,
          days: c.days.filter((d) => d.scored),
        })),
      });
    }
    res.json({ success: true, data });
  } catch (err) {
    console.error('getMyOjt error:', err);
    fail(res, 500, 'Gagal memuat nilai OJT');
  }
};
