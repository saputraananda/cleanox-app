import { academyPool } from '../../../shared/db/cleanox.js';
import { canFinish, embedUrl, remainingSeconds } from '../utils/academyLibrary.js';
import { findOwnParticipant } from './academy.controller.js';

const toVideo = (v) => ({ id: v.id, title: v.title, duration_seconds: v.duration_seconds, embed_url: embedUrl(v.drive_file_id) });

/** Library terbuka untuk semua karyawan; menontonnya tidak dicatat. */
export const listLibrary = async (_req, res) => {
  try {
    const [rows] = await academyPool.query(
      `SELECT id, title, drive_file_id, duration_seconds FROM mst_library_video WHERE is_active = 1 ORDER BY title, id`
    );
    res.json({ success: true, data: rows.map(toVideo) });
  } catch (err) {
    console.error('listLibrary error:', err);
    res.status(500).json({ success: false, message: 'Gagal memuat library' });
  }
};

export const getLibraryVideo = async (req, res) => {
  try {
    const [[video]] = await academyPool.query(
      `SELECT id, title, drive_file_id, duration_seconds FROM mst_library_video WHERE id = ? AND is_active = 1`,
      [req.params.id]
    );
    if (!video) return res.status(404).json({ success: false, message: 'Video tidak ditemukan' });
    res.json({ success: true, data: toVideo(video) });
  } catch (err) {
    console.error('getLibraryVideo error:', err);
    res.status(500).json({ success: false, message: 'Gagal memuat video' });
  }
};

/** Video wajib milik batch peserta, aktif, dan peserta sudah lewat pre-test. Mengembalikan [status, pesan] atau null. */
async function trainingVideoBlocker(participant, videoId) {
  if (!participant || participant.batch_status === 'CANCELLED') return [404, 'Training tidak ditemukan'];
  if (participant.status === 'ASSIGNED') return [400, 'Kerjakan pre-test dulu'];
  if (participant.status === 'ABSENT') return [400, 'Kamu tidak hadir di training ini'];
  const [[row]] = await academyPool.query(
    `SELECT v.id FROM tr_batch_video bv JOIN mst_library_video v ON v.id = bv.video_id AND v.is_active = 1
     WHERE bv.batch_id = ? AND bv.video_id = ?`,
    [participant.batch_id, videoId]
  );
  return row ? null : [404, 'Video tidak ditemukan di training ini'];
}

const progressOf = async (participantId, videoId) => {
  const [[row]] = await academyPool.query(
    `SELECT v.id, v.title, v.drive_file_id, v.duration_seconds, pv.finished_at IS NOT NULL AS finished,
            UNIX_TIMESTAMP(pv.started_at) * 1000 AS started_ms, UNIX_TIMESTAMP(NOW()) * 1000 AS now_ms
     FROM mst_library_video v JOIN tr_participant_video pv ON pv.video_id = v.id AND pv.participant_id = ?
     WHERE v.id = ?`,
    [participantId, videoId]
  );
  return row;
};

/** Membuka video training: mencatat waktu mulai sekali saja, lalu mengembalikan video dan sisa waktu tunggu. */
export const startTrainingVideo = async (req, res) => {
  try {
    const participant = await findOwnParticipant((sql, params) => academyPool.query(sql, params), req.params.id, req.user.employee_id);
    const blocker = await trainingVideoBlocker(participant, req.params.videoId);
    if (blocker) return res.status(blocker[0]).json({ success: false, message: blocker[1] });

    await academyPool.query(
      `INSERT INTO tr_participant_video (participant_id, video_id, started_at) VALUES (?, ?, NOW()) ON DUPLICATE KEY UPDATE id = id`,
      [participant.id, req.params.videoId]
    );
    const row = await progressOf(participant.id, req.params.videoId);
    res.json({
      success: true,
      data: {
        ...toVideo(row),
        finished: Boolean(row.finished),
        remaining_seconds: row.finished ? 0 : remainingSeconds(Number(row.started_ms), row.duration_seconds, Number(row.now_ms)),
      },
    });
  } catch (err) {
    console.error('startTrainingVideo error:', err);
    res.status(500).json({ success: false, message: 'Gagal membuka video' });
  }
};

/** Menandai video selesai. Ditolak bila durasi video belum lewat sejak video dibuka. */
export const finishTrainingVideo = async (req, res) => {
  try {
    const participant = await findOwnParticipant((sql, params) => academyPool.query(sql, params), req.params.id, req.user.employee_id);
    const blocker = await trainingVideoBlocker(participant, req.params.videoId);
    if (blocker) return res.status(blocker[0]).json({ success: false, message: blocker[1] });

    const row = await progressOf(participant.id, req.params.videoId);
    if (!row) return res.status(400).json({ success: false, message: 'Buka video dulu' });
    if (!row.finished) {
      if (!canFinish(Number(row.started_ms), row.duration_seconds, Number(row.now_ms))) {
        const wait = remainingSeconds(Number(row.started_ms), row.duration_seconds, Number(row.now_ms));
        return res.status(400).json({ success: false, message: `Video belum selesai, tunggu ${wait} detik lagi` });
      }
      await academyPool.query(
        `UPDATE tr_participant_video SET finished_at = NOW() WHERE participant_id = ? AND video_id = ? AND finished_at IS NULL`,
        [participant.id, req.params.videoId]
      );
    }
    res.json({ success: true, message: 'Video selesai' });
  } catch (err) {
    console.error('finishTrainingVideo error:', err);
    res.status(500).json({ success: false, message: 'Gagal menyimpan progres video' });
  }
};
