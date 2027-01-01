'use client';

// SAVED-THINGS — a drawing by hand: three inks, one way back. The paper is white in the dark look too, for it becomes a picture.
import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';
import { Undo2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { problemWords, saveThing, sayKept, type SavedConfig } from '@/lib/saved-client';
import { useWords } from '@/lib/screen-words';
import { cn } from '@/lib/utils';

export const INKS = [['Navy ink', '#1D2751'], ['Red ink', '#E5484D'], ['Green ink', '#5E8F78']] as const;
export const PAPER = { width: 1200, height: 900, line: 7 };
export type Stroke = { ink: string; points: [number, number][] };
/** A drawing not kept yet survives a closed window. */
const paper: { strokes: Stroke[]; title: string } = { strokes: [], title: '' };

type Pen = Pick<CanvasRenderingContext2D, 'fillStyle' | 'strokeStyle' | 'lineWidth' | 'lineCap' | 'lineJoin' | 'fillRect' | 'beginPath' | 'moveTo' | 'lineTo' | 'quadraticCurveTo' | 'stroke'>;
export function drawAll(pen: Pen, strokes: readonly Stroke[]): void {
  pen.fillStyle = '#FFFFFF'; pen.fillRect(0, 0, PAPER.width, PAPER.height);
  pen.lineWidth = PAPER.line; pen.lineCap = 'round'; pen.lineJoin = 'round';
  for (const { ink, points } of strokes) {
    pen.strokeStyle = ink; pen.beginPath(); pen.moveTo(...points[0]!);
    // Through the middles: a hand's line is round, not a row of corners.
    for (let i = 1; i < points.length - 1; i += 1) { const [x, y] = points[i]!, [nx, ny] = points[i + 1]!; pen.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2); }
    pen.lineTo(...points.at(-1)!); pen.stroke();
  }
}

export function SketchPad({ config, door, onKept }: { config: SavedConfig; door: string; onKept: () => void }) {
  const words = useWords(), router = useRouter(), canvas = useRef<HTMLCanvasElement>(null), hand = useRef<number | null>(null);
  const [ink, setInk] = useState<string>(INKS[0][1]), [count, setCount] = useState(paper.strokes.length), [title, setTitle] = useState(paper.title), [busy, setBusy] = useState(false);
  const draw = useCallback((): void => { const pen = canvas.current?.getContext('2d'); if (pen) drawAll(pen, paper.strokes); }, []);
  useEffect(draw, [draw, count]);
  const spot = (event: { clientX: number; clientY: number }): [number, number] => { const at = canvas.current!.getBoundingClientRect(); return [Math.round((event.clientX - at.left) * PAPER.width / at.width), Math.round((event.clientY - at.top) * PAPER.height / at.height)]; };
  const down = (event: PointerEvent<HTMLCanvasElement>): void => {
    // One hand draws; a second finger or a resting palm does not.
    if (hand.current !== null || busy || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault(); hand.current = event.pointerId; event.currentTarget.setPointerCapture?.(event.pointerId);
    const at = spot(event); paper.strokes.push({ ink, points: [at, [at[0] + 0.1, at[1]]] }); draw();
  };
  const move = (event: PointerEvent<HTMLCanvasElement>): void => {
    if (hand.current !== event.pointerId) return;
    const all = event.nativeEvent.getCoalescedEvents?.() ?? []; for (const one of all.length ? all : [event.nativeEvent]) paper.strokes.at(-1)!.points.push(spot(one));
    draw();
  };
  const up = (event: PointerEvent<HTMLCanvasElement>): void => { if (hand.current === event.pointerId) { hand.current = null; setCount(paper.strokes.length); } };
  const back = (): void => { if (hand.current !== null) return; paper.strokes.pop(); setCount(paper.strokes.length); };
  const keep = async (): Promise<void> => {
    if (busy || !paper.strokes.length) return; setBusy(true);
    try {
      const picture = await new Promise<Blob | null>((done) => canvas.current!.toBlob(done, 'image/png')); if (!picture) throw new Error('no-picture');
      const done = await saveThing(config, { file: new File([picture], 'sketch.png', { type: 'image/png' }), drawn: true, title: title.trim(), door });
      paper.strokes = []; paper.title = ''; sayKept(done, words, (href) => router.push(href)); onKept();
    } catch (error) { toast.error(words(problemWords(error))); } finally { setBusy(false); }
  };
  return <div className="space-y-3" data-el="saved.sketch" onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'z' && (event.target as HTMLElement).tagName !== 'INPUT') { event.preventDefault(); back(); } }}>
    <div className="overflow-hidden rounded-lg border border-border">
      <canvas ref={canvas} width={PAPER.width} height={PAPER.height} tabIndex={0} aria-label={words('Paper to draw on')} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} className="block aspect-[4/3] w-full cursor-crosshair touch-none outline-none" />
      <div className="flex items-center justify-between border-t border-border px-2 py-1">
        <Button variant="ghost" className="max-sm:h-11" disabled={!count} onClick={back}><Undo2 strokeWidth={1.75} />{words('Undo')}</Button>
        <div className="flex" role="group">{INKS.map(([name, color]) => <button key={color} type="button" aria-label={words(name)} title={words(name)} aria-pressed={ink === color} onClick={() => setInk(color)} className="flex size-9 items-center justify-center max-sm:size-11"><span className={cn('size-5 rounded-full border border-border', ink === color && 'ring-2 ring-ring ring-offset-2 ring-offset-background')} style={{ background: color }} /></button>)}</div>
      </div>
    </div>
    <div className="flex gap-2 max-sm:flex-col max-sm:[&_button]:h-11">
      <Input data-el="saved.sketch-name" value={title} onChange={(event) => { setTitle(event.target.value); paper.title = event.target.value; }} placeholder={words('A name, if you like')} aria-label={words('A name, if you like')} className="max-sm:h-11" onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); void keep(); } }} />
      <Button data-el="saved.sketch-keep" disabled={busy || !count} onClick={() => void keep()}>{words('Keep in Saved')}</Button>
    </div>
  </div>;
}
