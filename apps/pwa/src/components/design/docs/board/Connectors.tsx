'use client';

import { useRef, useState, type ReactNode } from 'react';
import { useWords } from '@/lib/screen-words';

export type ConnectorNote = { id: string; left: number; top: number; width: number; height: number };

/** Hover controls are separate from the drawing, so they never become saved elements. */
export function Connectors({ children, disabled, noteAt, join }: {
  children: ReactNode;
  disabled: boolean;
  noteAt: (x: number, y: number) => ConnectorNote | null;
  join: (from: string, to: string | null, x: number, y: number) => void;
}) {
  const t = useWords();
  const surface = useRef<HTMLDivElement>(null);
  const drag = useRef<string | null>(null);
  const [note, setNote] = useState<ConnectorNote | null>(null);
  const [error, setError] = useState(false);
  const parent = surface.current?.getBoundingClientRect();
  const points = note && parent ? [
    { left: note.left + note.width / 2, top: note.top },
    { left: note.left + note.width, top: note.top + note.height / 2 },
    { left: note.left + note.width / 2, top: note.top + note.height },
    { left: note.left, top: note.top + note.height / 2 },
  ] : [];
  return <div ref={surface} className="relative h-full w-full" onPointerMoveCapture={event => {
    if (!disabled && !drag.current && !event.buttons) setNote(noteAt(event.clientX, event.clientY));
  }} onPointerLeave={() => { if (!drag.current) setNote(null); }}>
    {children}
    {!disabled && note && parent && points.map((point, index) => <button key={index} type="button"
      data-el="design.docs.board.connector-handle" aria-label={t('Connect note')}
      className="absolute z-10 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border border-primary bg-surface"
      style={{ left: point.left - parent.left, top: point.top - parent.top }}
      onPointerDown={event => { event.preventDefault(); event.stopPropagation(); drag.current = note.id; event.currentTarget.setPointerCapture(event.pointerId); }}
      onPointerCancel={() => { drag.current = null; setNote(null); }}
      onPointerUp={event => {
        event.preventDefault(); event.stopPropagation();
        const source = drag.current, target = noteAt(event.clientX, event.clientY);
        drag.current = null; setNote(target);
        if (source && source !== target?.id) {
          try { join(source, target?.id ?? null, event.clientX, event.clientY); setError(false); } catch { setError(true); }
        }
      }} />)}
    {error && <p role="alert" className="absolute bottom-2 left-2 z-10 rounded bg-surface p-2 text-sm">{t('The notes could not be connected. Try again.')}</p>}
  </div>;
}
