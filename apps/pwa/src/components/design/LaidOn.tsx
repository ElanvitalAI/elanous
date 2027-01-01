'use client';

// DESIGN-LOGO-ON-A-PHOTO — a picture on a surface of a photo, as the hand sees it: four corners to pull, a few plain choices, and the picture itself
// drawn here by the same calculation (src/design/embeds/on-surface.ts) until the finished one comes back from the computer of the board.
import { useCallback, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { useWords } from '@/lib/screen-words';
import type { CanvasOp } from '../../../../../src/design/canvas-ops';
import type { DesignFrame, DesignLayer } from '../../../../../src/design/design-model';
import { finished, isOld, laidOf, originalOf, photoUnder } from '../../../../../src/design/embeds/laid';
import { smaller, type Corners, type Sizes } from '../../../../../src/design/embeds/on-surface';

const LIVE_SIDE = 480; // not-policy: fine enough while a hand moves; the finished picture is sharper
const MOST_SIDE = 1600; // not-policy: more of an original than the finished picture can show
type Ready = { readonly of: string; readonly size: { readonly w: number; readonly h: number }; readonly sizes: Sizes };
const ink = (w: number, h: number): CanvasRenderingContext2D | null => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c.getContext?.('2d', { willReadFrequently: true }) ?? null; };

async function points(original: string): Promise<Ready | null> {
  const image = new Image(); image.src = original; await image.decode();
  const by = Math.min(1, MOST_SIDE / Math.max(image.naturalWidth, image.naturalHeight)), w = Math.max(1, Math.round(image.naturalWidth * by)), h = Math.max(1, Math.round(image.naturalHeight * by)), c = ink(w, h);
  if (!c) return null;
  c.drawImage(image, 0, 0, w, h);
  return { of: original, size: { w, h }, sizes: smaller({ w, h, data: c.getImageData(0, 0, w, h).data }) };
}

/** The frame as it looks now: what lies on a surface in another way than its finished picture is drawn here, in the same moment. */
export function useLaidPictures(): (frame: DesignFrame) => DesignFrame {
  const ready = useRef(new Map<string, Ready | 'coming'>()), drawn = useRef(new Map<string, { readonly key: string; readonly src: string }>()), [, again] = useState(0);
  return useCallback((frame) => {
    const put = (list: readonly DesignLayer[]): readonly DesignLayer[] => list.map((l, i) => {
      const laid = laidOf(l), children = l.children ? put(l.children) : undefined;
      if (!laid || !l.at || !isOld(l, laid)) return children && children.some((c, n) => c !== l.children![n]) ? { ...l, children } : l;
      const original = originalOf(l.imageData!), got = ready.current.get(l.id);
      if (got === 'coming') return l;
      if (!got || got.of !== original) {
        ready.current.set(l.id, 'coming');
        void points(original).catch(() => null).then((made) => { if (made) { ready.current.set(l.id, made); again((n) => n + 1); } }); // none: the finished picture comes a moment later
        return l;
      }
      const photo = photoUnder(list, i, frame), key = JSON.stringify([laid, l.at, photo]), had = drawn.current.get(l.id);
      if (had?.key === key) return { ...l, imageSrc: had.src };
      const made = finished(got.size, got.sizes, laid, l.at, photo, Math.min(2, LIVE_SIDE / Math.max(l.at.w, l.at.h))), c = ink(made.w, made.h); // not-policy: twice as sharp as its place
      if (!c) return l;
      const field = c.createImageData(made.w, made.h); field.data.set(made.data); c.putImageData(field, 0, 0);
      const src = c.canvas.toDataURL('image/png');
      drawn.current.set(l.id, { key, src });
      return { ...l, imageSrc: src };
    });
    const layers = put(frame.layers);
    return layers.some((l, i) => l !== frame.layers[i]) ? { ...frame, layers } : frame;
  }, []);
}

/** The surface, and its corners to pull. */
export function CornerHandles({ corners, zoom, finger, pulled }: { readonly corners: Corners; readonly zoom: number; readonly finger: boolean; readonly pulled?: (corner: number, event: ReactPointerEvent) => void }) {
  const t = useWords(), dot = 11 / zoom, reach = (finger ? 40 : 22) / zoom; // not-policy: sizes on the screen, whatever the zoom
  const names = [t('Top left corner'), t('Top right corner'), t('Bottom right corner'), t('Bottom left corner')];
  return (
    <div data-el="design.studio.corner-hold" style={{ position: 'absolute', left: 0, top: 0, pointerEvents: 'none' }}>
      <svg width={1} height={1} style={{ position: 'absolute', left: 0, top: 0, overflow: 'visible' }}>
        <polygon data-el="design.studio.quad-outline" points={corners.map((c) => `${c.x},${c.y}`).join(' ')} fill="none" stroke="#0ea5e9" strokeWidth={1.5 / zoom} /></svg>
      {pulled && corners.map((c, i) => (
        <span key={i} data-el="design.studio.corner-handle" data-corner={String(i)} aria-label={names[i]} title={names[i]} role="img" onPointerDown={(event) => pulled(i, event)}
          style={{ position: 'absolute', left: c.x - reach / 2, top: c.y - reach / 2, width: reach, height: reach, cursor: 'grab', pointerEvents: 'auto', display: 'grid', placeItems: 'center' }}>
          <i style={{ width: dot, height: dot, background: '#fff', border: `${2 / zoom}px solid #0ea5e9`, borderRadius: '50%' }} /></span>))}
    </div>
  );
}

const ROW = 'flex items-center gap-2 text-xs text-muted-foreground';
/** How one picture lies on the photo under it. */
export function LaidFields({ frame, layer, send }: { readonly frame: string; readonly layer: DesignLayer; readonly send: (ops: readonly CanvasOp[]) => unknown }) {
  const t = useWords(), laid = laidOf(layer), lay = (to: Omit<Extract<CanvasOp, { op: 'lay-on' }>, 'op' | 'frame' | 'layer'>): void => { send([{ op: 'lay-on', frame, layer: layer.id, ...to }]); };
  const two = (label: string, el: string, options: ReadonlyArray<readonly [string, boolean, () => void]>): ReactNode => (
    <div role="group" aria-label={label} data-el={`design.studio.${el}`} className="flex gap-1">
      {options.map(([words, on, act]) => <button key={words} type="button" aria-pressed={on} onClick={on ? undefined : act} className="flex-1 rounded-md border border-border px-1 py-1 text-xs aria-pressed:bg-accent">{words}</button>)}</div>
  );
  return (
    <section data-el="design.studio.surface" aria-label={t('On a photo')} className="space-y-2">
      <button type="button" data-el="design.studio.corners-toggle" aria-pressed={laid !== null} onClick={() => (laid ? send([{ op: 'lay-off', frame, layer: layer.id }]) : lay({}))} className="w-full rounded-md border border-border px-2 py-1 text-xs hover:bg-accent">{laid ? t('Make it flat again') : t('Lay it on a surface of the photo')}</button>
      {laid && <>
        <p className="text-xs text-muted-foreground">{t('Pull the four round points to the corners of the sign, door or card.')}</p>
        {two(t('How it fills the surface'), 'lay-fit', [[t('Keep its shape'), laid.fit === 'inside', () => lay({ fit: 'inside' })], [t('Fill the surface'), laid.fit === 'fill', () => lay({ fit: 'fill' })]])}
        {two(t('How it looks on the photo'), 'lay-print', [[t('As it is'), !laid.printed, () => lay({ printed: false })], [t('Like print'), laid.printed, () => lay({ printed: true })]])}
        {laid.fit === 'inside' && <Slide el="lay-size" label={t('Size')} from={5} value={laid.size} keep={(size) => lay({ size })} />}
        <Slide el="strength" label={t('Strength')} from={0} value={layer.style?.opacity ?? 1} keep={(opacity) => send([{ op: 'set-layer', frame, layer: layer.id, style: { opacity } }])} />
      </>}
    </section>
  );
}
/** Kept when the hand lets go: one step back takes it back. */
function Slide({ el, label, from, value, keep }: { readonly el: string; readonly label: string; readonly from: number; readonly value: number; readonly keep: (part: number) => void }) {
  const [now, setNow] = useState<number | null>(null), shown = now ?? Math.round(value * 100);
  const done = (): void => { if (now !== null && now !== Math.round(value * 100)) keep(now / 100); setNow(null); };
  return <label className={ROW}><span className="w-12 shrink-0">{label}</span>
    <input data-el={`design.studio.${el}`} type="range" min={from} max={100} value={shown} onInput={(event) => setNow(Number(event.currentTarget.value))} onChange={(event) => setNow(Number(event.target.value))} onPointerUp={done} onKeyUp={done} onBlur={done} className="min-w-0 flex-1" /><span className="w-9 text-right tabular-nums">{shown}%</span></label>;
}
