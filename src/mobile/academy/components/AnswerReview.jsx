import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Check, Clock, Minus, X } from 'lucide-react';
import { setPageTitle } from '../support/pageTitle.js';
import AcademyShell, { Card, Message } from './AcademyShell.jsx';
import { RESULT_META, api, errorMessage, fmt, scoreTone } from '../academyShared.js';

const PHASE_LABEL = { PRE: 'Pre-test', POST: 'Post-test' };

// Benar dan Salah memakai palet RESULT_META. Warna tidak berdiri sendiri: ada ikon dan teks.
const VERDICT = {
  1: { label: 'Benar', Icon: Check, cls: RESULT_META.LULUS.cls },
  0: { label: 'Salah', Icon: X, cls: RESULT_META.TIDAK_LULUS.cls },
  partial: { label: 'Benar, kurang lengkap', Icon: Minus, cls: RESULT_META.LULUS_PERBAIKAN.cls },
  pending: { label: 'Menunggu penilaian', Icon: Clock, cls: 'bg-slate-50 text-slate-500 border-slate-200' },
};

// is_correct adalah poin yang didapat: poin penuh benar, nol salah, di antaranya benar sebagian.
function verdictKey({ is_correct, max_points }) {
  if (is_correct === null) return 'pending';
  if (is_correct >= max_points) return 1;
  return is_correct === 0 ? 0 : 'partial';
}

function Question({ question }) {
  const verdict = VERDICT[verdictKey(question)];
  return (
    <div className="py-3 border-b border-slate-100 last:border-0">
      <p className="text-[13px] font-bold text-slate-800">
        {question.number}. {question.question_text}
      </p>
      {question.type === 'ESSAY' ? (
        <p className="mt-2 rounded-xl bg-slate-50 px-3 py-2 text-[12.5px] text-slate-700 whitespace-pre-wrap">
          {question.answer_text || 'Tidak dijawab'}
        </p>
      ) : (
        <ul className="mt-2 space-y-1.5">
          {question.options.map((o) => (
            <li
              key={o.id}
              className={`rounded-xl border px-3 py-2 text-[12.5px] font-semibold ${
                o.correct
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                  : o.selected
                    ? 'border-[#5f1340] bg-[#5f1340]/5 text-[#5f1340]'
                    : 'border-slate-200 text-slate-500'
              }`}
            >
              {o.option_text}
              {o.correct && (
                <span className="ml-1.5 inline-flex items-center gap-0.5 text-[11px] font-black">
                  <Check className="w-3 h-3" aria-hidden="true" />
                  Kunci
                </span>
              )}
              {o.selected && <span className="ml-1.5 text-[11px] font-black">(jawabanmu)</span>}
            </li>
          ))}
        </ul>
      )}
      <span className={`inline-flex items-center gap-1 mt-2 rounded-full border px-2.5 py-1 text-[11px] font-black ${verdict.cls}`}>
        <verdict.Icon className="w-3.5 h-3.5" aria-hidden="true" />
        {verdict.label}
      </span>
    </div>
  );
}

export default function AnswerReview() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [review, setReview] = useState(null);
  const [error, setError] = useState('');
  const [phase, setPhase] = useState('PRE');

  useEffect(() => {
    setPageTitle('Jawaban saya');
    api
      .get(`/academy/trainings/${id}/answers`)
      .then((res) => setReview(res.data.data))
      .catch((err) => {
        if (err?.response?.status === 401) return navigate('/login');
        setError(errorMessage(err, 'Gagal memuat jawaban'));
      });
  }, [id, navigate]);

  if (!review) {
    return (
      <AcademyShell title="Jawaban saya" backTo={`/mobile-worker/academy/${id}`}>
        {error ? <Message tone="error">{error}</Message> : <Message>Memuat...</Message>}
      </AcademyShell>
    );
  }

  return (
    <AcademyShell title="Jawaban saya" subtitle={review.training_name} backTo={`/mobile-worker/academy/${id}`}>
      <div role="group" aria-label="Pilih test" className="flex gap-2">
        {review.tests.map((test) => (
          <button
            key={test.phase}
            type="button"
            aria-pressed={phase === test.phase}
            onClick={() => setPhase(test.phase)}
            className={`flex-1 rounded-2xl py-3 text-[13px] font-black ${
              phase === test.phase
                ? 'bg-gradient-to-r from-[#5f1340] to-[#8a245c] text-white shadow-lg'
                : 'bg-white border border-slate-200 text-slate-500'
            }`}
          >
            {PHASE_LABEL[test.phase]}
          </button>
        ))}
      </div>

      {review.tests
        .filter((test) => test.phase === phase)
        .map((test) => (
        <Card key={test.phase}>
          <div className="flex items-center justify-between mb-1">
            <h2 className="text-[11px] font-black uppercase tracking-wider text-slate-400">{PHASE_LABEL[test.phase]}</h2>
            <span className={`text-[13px] font-black ${scoreTone(test.score, review.pass_score, review.pass_with_fix_score)}`}>
              Nilai {fmt(test.score)}
            </span>
          </div>
          {test.questions.some((q) => q.options.length > 0) && (
            <p className="mb-1 text-[11.5px] font-medium text-slate-500">Opsi bertanda Kunci adalah jawaban yang benar.</p>
          )}
          {test.questions.length ? (
            test.questions.map((q) => <Question key={q.id} question={q} />)
          ) : (
            <p className="text-[12px] text-slate-400 font-semibold py-2">Tidak ada jawaban tercatat</p>
          )}
        </Card>
      ))}
    </AcademyShell>
  );
}
