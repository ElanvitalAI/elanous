'use client';

import { useEffect, useState, type PointerEvent } from 'react';
import { useWords } from '@/lib/screen-words';

// The ratio is a presentation preference, not a document change.
export function DocSplit({ project, onRatio }: { readonly project: string; readonly onRatio: (ratio: number) => void }) {
  const t = useWords();
  const key = `elanous.docs.split:${project}`;
  const [ratio, setRatio] = useState(() => {
    try {
      const value = Number(localStorage.getItem(key));
      return value >= 20 && value <= 80 ? value : 50; // not-policy: keep both panes usable
    } catch { return 50; }
  });
  useEffect(() => { onRatio(ratio); }, [ratio, onRatio]);
  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const bounds = event.currentTarget.parentElement!.getBoundingClientRect();
    if (!bounds.width) return;
    const next = Math.max(20, Math.min(80, (event.clientX - bounds.left) / bounds.width * 100)); // not-policy: keep both panes usable
    setRatio(next);
    try { localStorage.setItem(key, String(next)); } catch { /* storage is optional */ }
  };
  return <div role="separator" aria-label={t('Resize document columns')} aria-orientation="vertical" data-el="design.docs.divider"
    className="absolute inset-y-0 z-10 hidden w-2 -translate-x-1/2 cursor-col-resize bg-border sm:block"
    style={{ left: `${ratio}%` }} onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
    onPointerMove={move} onPointerUp={(event) => event.currentTarget.releasePointerCapture(event.pointerId)} />;
}
