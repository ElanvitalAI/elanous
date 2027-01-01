'use client';

// CAPTURE-THEN-DRAW — the taken picture over the whole window: the person pulls a rectangle with the mouse, the pen or a finger.
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { useWords } from '@/lib/screen-words';
import { cut, partOf, type Part } from '@/lib/draw/take-area';

type Point = { readonly x: number; readonly y: number };

export function AreaPick({ picture, onPart, onClose }: { picture: Blob; onPart: (part: Blob) => void; onClose: () => void }) {
  const t = useWords(), image = useRef<HTMLImageElement | null>(null), box = useRef<HTMLDivElement | null>(null), finger = useRef<number | null>(null);
  const [src, setSrc] = useState(''), [from, setFrom] = useState<Point | null>(null), [to, setTo] = useState<Point | null>(null);
  useEffect(() => { const url = URL.createObjectURL(picture); setSrc(url); return () => URL.revokeObjectURL(url); }, [picture]);
  useEffect(() => { box.current?.focus(); }, []);
  const shown = (): Part => { const { left, top, width, height } = image.current!.getBoundingClientRect(); return { x: left, y: top, width, height }; };
  const down = (event: PointerEvent): void => {
    if (finger.current !== null || (event.target as Element).closest('button')) return;
    finger.current = event.pointerId; event.currentTarget.setPointerCapture(event.pointerId);
    const at = { x: event.clientX, y: event.clientY }; setFrom(at); setTo(at);
  };
  const up = (event: PointerEvent): void => {
    if (event.pointerId !== finger.current || !from) return;
    finger.current = null;
    const seen = image.current!, part = partOf(from, { x: event.clientX, y: event.clientY }, shown(), { width: seen.naturalWidth, height: seen.naturalHeight });
    setFrom(null); setTo(null);
    if (part) void cut(picture, part).then(onPart, onClose);
  };
  const stop = (): void => { finger.current = null; setFrom(null); setTo(null); };
  return (
    <div ref={box} role="dialog" aria-modal="true" aria-label={t('Capture a part')} data-elanous-area-pick tabIndex={-1}
      onKeyDown={(event) => { event.stopPropagation(); if (event.key === 'Escape') onClose(); if (event.key === 'Enter' && event.target === box.current) onPart(picture); }}
      onPointerDown={down} onPointerMove={(event) => { if (event.pointerId === finger.current) setTo({ x: event.clientX, y: event.clientY }); }} onPointerUp={up} onPointerCancel={stop}
      className="elanous-draw fixed inset-0 z-50 flex cursor-crosshair items-center justify-center bg-background text-foreground outline-none">
      {src && <img ref={image} src={src} alt="" draggable={false} className="pointer-events-none max-h-full max-w-full" />}
      <div className="pointer-events-none absolute inset-0 bg-foreground/10" />
      {from && to && <div className="pointer-events-none fixed border-2 border-primary bg-primary/10" style={{ left: Math.min(from.x, to.x), top: Math.min(from.y, to.y), width: Math.abs(to.x - from.x), height: Math.abs(to.y - from.y) }} />}
      <div className="absolute bottom-6 left-1/2 flex w-max max-w-full -translate-x-1/2 cursor-default items-center gap-2 rounded-2xl border border-border bg-card p-2 pl-4 shadow-lg" hidden={from !== null}>
        <span className="text-sm">{t('Pull a rectangle around the part you want')}</span>
        <button type="button" onClick={() => onPart(picture)} className="h-11 rounded-lg px-3 text-sm font-medium hover:bg-accent">{t('Take it all')}</button>
        <button type="button" onClick={onClose} className="h-11 rounded-lg px-3 text-sm font-medium hover:bg-accent">{t('Close')}</button>
      </div>
    </div>
  );
}
