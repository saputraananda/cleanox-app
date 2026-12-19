import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { setPageTitle } from '../support/pageTitle.js';
import AcademyShell, { Card, Message } from './AcademyShell.jsx';
import { api, errorMessage } from '../academyShared.js';

const actionBtnCls =
  'w-full rounded-2xl bg-gradient-to-r from-[#20492C] to-[#295733] py-3 text-[13px] font-black text-white shadow-lg active:scale-[0.98] transition-transform disabled:opacity-50 disabled:active:scale-100';

const ghostBtnCls =
  'w-full rounded-2xl border border-[#295733]/30 bg-white py-2.5 text-[12px] font-bold text-[#20492C] active:scale-[0.98] transition-transform';

const fmtWait = (total) => `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;

// Dua mode: /academy/library/:videoId (bebas, tidak dicatat) dan /academy/:id/video/:videoId (video training: dicatat,
// tombol selesai aktif setelah durasi video lewat; server yang menentukan).
export default function VideoPage() {
  const { id, videoId } = useParams();
  const navigate = useNavigate();
  const [video, setVideo] = useState(null);
  const [remaining, setRemaining] = useState(0);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const playerRef = useRef(null);
  const backTo = id ? `/mobile-worker/academy/${id}` : '/mobile-worker/academy?tab=library';

  useEffect(() => {
    setPageTitle('Alora Academy');
    const request = id ? api.post(`/academy/trainings/${id}/videos/${videoId}/start`) : api.get(`/academy/library/${videoId}`);
    request
      .then((res) => {
        setVideo(res.data.data);
        setRemaining(res.data.data.remaining_seconds ?? 0);
      })
      .catch((err) => {
        if (err?.response?.status === 401) return navigate('/login');
        setError(errorMessage(err, 'Gagal memuat video'));
      });
  }, [id, videoId, navigate]);

  useEffect(() => {
    if (remaining <= 0) return undefined;
    const timer = setTimeout(() => setRemaining((r) => r - 1), 1000);
    return () => clearTimeout(timer);
  }, [remaining]);

  // Layar penuh hanya bisa dimulai dari gestur pengguna; kunci landscape didukung Chrome Android, iPhone mengabaikannya.
  useEffect(() => {
    const onChange = () => {
      const active = Boolean(document.fullscreenElement);
      setIsFullscreen(active);
      if (!active) screen.orientation?.unlock?.();
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const enterFullscreen = async () => {
    try {
      await playerRef.current.requestFullscreen();
      await screen.orientation?.lock?.('landscape');
    } catch {
      // Tidak didukung atau ditolak: pemutar Drive tetap punya ikon layar penuh sendiri.
    }
  };

  const finish = async () => {
    setSaving(true);
    try {
      await api.post(`/academy/trainings/${id}/videos/${videoId}/finish`);
      navigate(backTo);
    } catch (err) {
      setError(errorMessage(err, 'Gagal menyimpan progres video'));
      setSaving(false);
    }
  };

  if (!video) {
    return (
      <AcademyShell title="Video" backTo={backTo}>
        {error ? <Message tone="error">{error}</Message> : <Message>Memuat...</Message>}
      </AcademyShell>
    );
  }

  const fullscreenBtn = document.fullscreenEnabled && (
    <button type="button" onClick={enterFullscreen} className={ghostBtnCls}>
      Layar penuh
    </button>
  );

  return (
    <AcademyShell title={video.title} backTo={backTo}>
      <div ref={playerRef} className={`-mx-4 overflow-hidden bg-black ${isFullscreen ? 'h-screen w-screen' : 'mt-6 aspect-[4/3]'}`}>
        <iframe src={video.embed_url} title={video.title} className="h-full w-full" allow="autoplay; encrypted-media; fullscreen" allowFullScreen />
      </div>
      {(!id || video.finished) && fullscreenBtn}
      {error && <Message tone="error">{error}</Message>}
      {id &&
        (video.finished ? (
          <Message>Video ini sudah selesai kamu tonton</Message>
        ) : (
          <Card className="space-y-3">
            {fullscreenBtn}
            <p className="text-[11.5px] text-slate-400">Tonton sampai habis. Tombol aktif setelah durasi video lewat.</p>
            <button type="button" onClick={finish} disabled={remaining > 0 || saving} className={actionBtnCls}>
              {remaining > 0 ? `Tunggu ${fmtWait(remaining)}` : saving ? 'Menyimpan...' : 'Saya sudah selesai menonton'}
            </button>
          </Card>
        ))}
    </AcademyShell>
  );
}
