'use client';

/** Writing right on the drawing: the words stand where they are drawn, in their own face and size. Leaving the field keeps them, Escape does not. */
import { useEffect, useRef, useState } from 'react';
import { useWords } from '@/lib/screen-words';
import type { Placed } from '../../../../../src/design/canvas-pick';
import type { DesignBoard } from '../../../../../src/design/design-model';
import { fontStack } from '../../../../../src/design/free-canvas';
import { layerPaint } from '../../../../../src/design/layer-style-edit';

export function WordsInPlace({ board, place, zoom, onDone }: { readonly board: DesignBoard; readonly place: Placed; readonly zoom: number; /** The new words, or null when they are left as they were. */ readonly onDone: (text: string | null) => void }) {
  const t = useWords(), { layer, box } = place, paint = layerPaint(board, layer), s = layer.style ?? {}, input = layer.kind === 'input', middle = layer.kind === 'button', [py, px] = s.padding ?? (input ? [0, 12] : [0, 0]);
  const [now, setNow] = useState(layer.text ?? (input ? '' : layer.name)), field = useRef<HTMLTextAreaElement | null>(null), done = useRef(false);
  useEffect(() => { field.current?.focus?.(); field.current?.select?.(); }, []);
  useEffect(() => { const one = field.current; if (one) { one.style.height = '0'; one.style.height = `${one.scrollHeight}px`; } }, [now]);
  const finish = (text: string | null): void => { if (done.current) return; done.current = true; onDone(text); };
  return (
    <div onPointerDown={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()} style={{ position: 'absolute', left: box.x, top: box.y, width: box.w, height: box.h, boxSizing: 'border-box', display: 'flex', alignItems: middle || input ? 'center' : 'flex-start', padding: `${py}px ${px}px`, outline: `${2 / zoom}px solid #0ea5e9`, transform: layer.at?.rotate ? `rotate(${layer.at.rotate}deg)` : undefined }}>
      <textarea ref={field} data-el="design.studio.write" aria-label={t('Write here')} rows={1} value={now} onChange={(event) => setNow(event.target.value)} onBlur={() => finish(now)}
        onKeyDown={(event) => { event.stopPropagation(); if (event.nativeEvent.isComposing) return; if (event.key === 'Escape') finish(null); else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey || middle || input)) { event.preventDefault(); finish(now); } }}
        style={{ width: '100%', minWidth: 0, minHeight: 0, maxHeight: '100%', resize: 'none', overflow: 'auto', border: 0, borderRadius: 0, padding: 0, margin: 0, background: 'transparent', outline: 'none', color: paint.color, caretColor: '#0ea5e9', fontFamily: fontStack(paint.fontFamily), fontSize: paint.fontSize, fontWeight: paint.fontWeight, lineHeight: `${paint.lineHeight}px`,
          letterSpacing: s.letterSpacing, fontStyle: s.italic ? 'italic' : undefined, textAlign: s.align ?? (middle ? 'center' : 'left') }} />
    </div>
  );
}
