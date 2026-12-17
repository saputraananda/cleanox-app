import React, { useEffect, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Card, Message } from './AcademyShell.jsx';
import Stars from './Stars.jsx';
import { RESULT_META, STAR_LABEL, api, errorMessage, fmt, fmtDate, fmtMonth } from '../academyShared.js';

// Nilai di bawah 2,5 ditonjolkan, seperti rapor di superapp.
const scoreCls = (value) => (Number(value) < 2.5 ? 'text-violet-700' : 'text-slate-800');
const starsOf = (value) => Math.max(0, Math.min(4, Math.round(Number(value))));

function Title({ children, hint }) {
  return (
    <div className="mb-2">
      <h2 className="text-[13.5px] font-black text-slate-800">{children}</h2>
      {hint && <p className="text-[11px] text-slate-400 mt-0.5">{hint}</p>}
    </div>
  );
}

function Empty({ children }) {
  return <p className="text-[12px] text-slate-400 py-1">{children}</p>;
}

function ScoreList({ items, empty }) {
  if (!items.length) return <Empty>{empty}</Empty>;
  return items.map((i) => (
    <div key={`${i.name}-${i.source}`} className="flex items-start justify-between gap-3 py-2 border-b border-slate-100 last:border-0">
      <span className="min-w-0">
        <span className="block text-[12.5px] font-semibold text-slate-700">{i.name}</span>
        <span className="block text-[10.5px] font-semibold text-slate-400">{i.source}</span>
      </span>
      <span className="flex flex-col items-end shrink-0">
        <Stars count={i.stars} />
        <span className={`text-[13px] font-black ${scoreCls(i.score)}`}>{fmt(i.score)}</span>
      </span>
    </div>
  ));
}

function Pair({ label, value, className = '' }) {
  return (
    <div>
      <span className="block text-[10px] font-black uppercase tracking-wider text-slate-400">{label}</span>
      <span className={`block text-[13px] font-black ${className || 'text-slate-800'}`}>{value}</span>
    </div>
  );
}

function PositionCard({ position, open, onToggle }) {
  return (
    <Card>
      <button type="button" onClick={onToggle} aria-expanded={open} className="w-full flex items-center justify-between gap-3 text-left">
        <span className="min-w-0">
          <span className="flex items-center gap-2 flex-wrap">
            <span className="text-[14px] font-black text-slate-800">{position.position_name}</span>
            {position.additional && (
              <span className="rounded-full bg-violet-50 px-2 py-0.5 text-[10px] font-black text-violet-700">Skill tambahan</span>
            )}
          </span>
          <span className="flex items-center gap-2 mt-1">
            <Stars count={position.star} />
            <span className="text-[11.5px] font-bold text-slate-500">
              {STAR_LABEL[position.star]} · {fmt(position.score)} dari 4
            </span>
          </span>
        </span>
        <ChevronDown className={`w-5 h-5 text-slate-300 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {open && (
        <div className="mt-3 space-y-3">
          {position.categories.map((c) => (
            <div key={`${c.kind}-${c.name}`}>
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-black uppercase tracking-wider text-slate-400">
                  {c.name} ({fmt(c.weight)}%){c.kind === 'SIKAP' ? ' · Sikap' : ''}
                </span>
                <span className={`text-[13px] font-black ${scoreCls(c.average)}`}>{fmt(c.average)}</span>
              </div>
              {c.items.map((i) => (
                <div key={i.name} className="flex items-center justify-between py-1.5 border-b border-slate-100 last:border-0">
                  <span className="text-[12px] text-slate-600 font-semibold">{i.name}</span>
                  <span className="flex items-center gap-2 shrink-0">
                    <Stars count={starsOf(i.score)} />
                    <span className={`text-[12.5px] font-black ${scoreCls(i.score)}`}>{fmt(i.score)}</span>
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

export default function RaporSaya() {
  const [rapor, setRapor] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api
      .get('/academy/rapor')
      .then((res) => setRapor(res.data?.data))
      .catch((err) => setError(errorMessage(err, 'Gagal memuat rapor')));
  }, []);

  if (error) return <Message tone="error">{error}</Message>;
  if (!rapor) return <Message>Memuat rapor...</Message>;

  const { profile } = rapor;
  return (
    <>
      <Card>
        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Rapor karyawan</p>
        <h2 className="text-[20px] font-black text-slate-800 leading-tight mt-1">{profile.full_name ?? '-'}</h2>
        <p className="text-[12px] text-slate-500 mt-1">
          Cabang: <b className="text-slate-800">{profile.outlet_name ?? '-'}</b> · Posisi: <b className="text-slate-800">{profile.position_name ?? '-'}</b>
        </p>
      </Card>

      <Card>
        <Title hint="Di bawah 3 bintang">Skill gap: 3 nilai terendah</Title>
        <ScoreList items={rapor.gap} empty="Belum ada nilai di bawah 3." />
      </Card>
      <Card>
        <Title hint="3 bintang ke atas">Skill terbaik: 3 nilai tertinggi</Title>
        <ScoreList items={rapor.best} empty="Belum ada nilai 3 ke atas." />
      </Card>

      <Card>
        <Title hint="Program training yang telah diikuti beserta hasil penilaiannya">Riwayat Training</Title>
        {!rapor.training.length && <Empty>Belum ada hasil training.</Empty>}
        {rapor.training.map((t) => {
          const result = RESULT_META[t.result_status];
          return (
            <div key={`${t.program}-${t.start_at}`} className="py-3 border-b border-slate-100 last:border-0">
              <div className="flex items-start justify-between gap-2">
                <span className="text-[13px] font-black text-slate-800">{t.program}</span>
                <span className="text-[11px] font-semibold text-slate-400 shrink-0">{fmtMonth(t.start_at)}</span>
              </div>
              <div className="grid grid-cols-4 gap-2 mt-2">
                <Pair label="Pre" value={fmt(t.pre)} />
                <Pair label="Post" value={fmt(t.post)} />
                <Pair label="Mentor" value={fmt(t.mentor)} />
                <Pair label="Akhir" value={fmt(t.final)} />
              </div>
              {result && (
                <span className={`inline-flex mt-2 rounded-full border px-2.5 py-1 text-[11px] font-black ${result.cls}`}>{result.label}</span>
              )}
            </div>
          );
        })}
      </Card>

      <Card>
        <Title hint="Program on-the-job training dan perkembangan nilainya">Riwayat OJT</Title>
        {!rapor.ojt.length && <Empty>Belum pernah mengikuti OJT.</Empty>}
        {rapor.ojt.map((o) => (
          <div key={`${o.program}-${o.start_date}`} className="py-3 border-b border-slate-100 last:border-0">
            <div className="flex items-start justify-between gap-2">
              <span className="text-[13px] font-black text-slate-800">{o.program}</span>
              <span className="text-[11px] font-semibold text-slate-400 shrink-0 text-right">
                {fmtDate(o.start_date)} – {fmtDate(o.end_date)}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-2 mt-2">
              <Pair label="Awal" value={fmt(o.awal)} />
              <Pair label="Akhir" value={fmt(o.akhir)} />
              <Pair
                label="Peningkatan"
                value={o.peningkatan === null ? 'belum ada' : `${o.peningkatan > 0 ? '+' : ''}${fmt(o.peningkatan)}`}
                className={o.peningkatan === null ? 'text-slate-400' : o.peningkatan >= 1 ? 'text-emerald-700' : 'text-slate-800'}
              />
            </div>
          </div>
        ))}
      </Card>

      <Card>
        <Title hint="Training yang pernah dibimbing dan penilaian dari peserta">Peran sebagai Mentor</Title>
        {!rapor.mentor.length && <Empty>Belum pernah menjadi mentor.</Empty>}
        {rapor.mentor.map((m) => (
          <div key={`${m.program}-${m.start_at}`} className="flex items-center justify-between gap-3 py-2 border-b border-slate-100 last:border-0">
            <span className="min-w-0">
              <span className="block text-[12.5px] font-bold text-slate-800">{m.program}</span>
              <span className="block text-[10.5px] text-slate-400">
                {fmtMonth(m.start_at)} · {m.peserta} peserta
              </span>
            </span>
            <span className="flex items-center gap-2 shrink-0">
              {m.rating !== null && <Stars count={starsOf(m.rating)} />}
              <span className={`text-[13px] font-black ${m.rating === null ? 'text-slate-400' : scoreCls(m.rating)}`}>{fmt(m.rating)}</span>
            </span>
          </div>
        ))}
      </Card>

      <div className="px-1">
        <Title hint="Tingkat kompetensi pada setiap posisi (skala 1–4)">Kompetensi per Posisi</Title>
      </div>
      {!rapor.positions.length && (
        <Card>
          <Empty>Belum ada penilaian skill matrix.</Empty>
        </Card>
      )}
      {rapor.positions.map((p) => (
        <PositionCard key={p.id} position={p} open={openId === p.id} onToggle={() => setOpenId(openId === p.id ? null : p.id)} />
      ))}

      <Card>
        <Title hint="Rata-rata penilaian sikap dari seluruh sumber penilaian">Penilaian Sikap</Title>
        <h3 className="text-[11px] font-black uppercase tracking-wider text-slate-400 mt-1">Perlu ditingkatkan (di bawah 3)</h3>
        {!rapor.sikap.perlu.length && <Empty>Tidak ada.</Empty>}
        {rapor.sikap.perlu.map((s) => (
          <div key={s.name} className="flex items-center justify-between py-1.5 border-b border-slate-100 last:border-0">
            <span className="text-[12.5px] font-semibold text-slate-700">{s.name}</span>
            <span className={`text-[13px] font-black ${scoreCls(s.average)}`}>{fmt(s.average)}</span>
          </div>
        ))}
        <h3 className="text-[11px] font-black uppercase tracking-wider text-slate-400 mt-3">Sudah baik (3 ke atas)</h3>
        {!rapor.sikap.baik.length && <Empty>Tidak ada.</Empty>}
        {rapor.sikap.baik.map((s) => (
          <div key={s.name} className="flex items-center justify-between py-1.5 border-b border-slate-100 last:border-0">
            <span className="text-[12.5px] font-semibold text-slate-700">{s.name}</span>
            <span className="text-[13px] font-black text-slate-800">{fmt(s.average)}</span>
          </div>
        ))}
      </Card>
    </>
  );
}
