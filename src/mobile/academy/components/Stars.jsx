import React from 'react';
import { Star } from 'lucide-react';

export default function Stars({ count }) {
  return (
    <span className="inline-flex items-center gap-0.5" aria-label={`Bintang ${count} dari 4`}>
      {[1, 2, 3, 4].map((n) => (
        <Star key={n} className={`w-4 h-4 ${n <= count ? 'fill-amber-400 text-amber-400' : 'text-slate-300'}`} aria-hidden="true" />
      ))}
    </span>
  );
}
