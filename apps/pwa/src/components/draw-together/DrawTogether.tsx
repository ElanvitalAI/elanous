'use client';

// DRAW-TOGETHER — the line in the lower bar of the drawing sheet: a person says what to draw and the AI draws it, one thing after another, on the same
// drawing. The person can draw meanwhile, stop it with one press, and take the AI's part back as one step.
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { ArrowUp, LoaderCircle, Square, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { library, type Lib } from '@/lib/design/excalidraw-package';
import { useWords } from '@/lib/screen-words';
import type { DrawingThing } from '../../../../../src/design/docs/excalidraw-ops';
import { askSteps, whyNot } from './ask';
import { drawByHand, type Played } from './hand';
import { measure } from './measure';
import { seenNow } from './seen';
import { takeWish } from './wish';

type Stage = 'quiet' | 'thinking' | 'drawing';
const FREE = { top: 88, bottom: 76, side: 24 } as const; // not-policy: the room the tools of the package take, in pixels
/** Where the panel with the colours ends: it stands on the left in a wide window only, as wide as its content. */
function afterPanel(): number {
  const panel = document.querySelector('.elanous-draw .App-menu__left')?.getBoundingClientRect(), paper = document.querySelector('.elanous-draw .excalidraw')?.getBoundingClientRect();
  return panel?.width && paper ? panel.right - paper.left + FREE.side / 2 : FREE.side;
}

/** The window moves only when something new would be drawn outside of it or behind the tools; then all of the drawing is shown. */
function intoView(board: ExcalidrawImperativeAPI, lib: Lib, fresh: readonly DrawingThing[]): void {
  if (!fresh.length) return;
  const { width, height, zoom, scrollX, scrollY } = board.getAppState(), from = afterPanel(), wide = width - from - FREE.side, high = height - FREE.top - FREE.bottom;
  const seen = (x: number, y: number) => { const sx = (x + scrollX) * zoom.value, sy = (y + scrollY) * zoom.value; return sx >= from && sx <= from + wide && sy >= FREE.top && sy <= FREE.top + high; };
  const own = lib.getCommonBounds(fresh as never);
  if (seen(own[0], own[1]) && seen(own[2], own[3])) return;
  const [left, top, right, bottom] = lib.getCommonBounds([...board.getSceneElements(), ...fresh] as never);
  const value = Math.max(0.1, Math.min(1, wide / Math.max(1, right - left), high / Math.max(1, bottom - top)));
  board.updateScene({ appState: { zoom: { value } as never, scrollX: (from + wide / 2) / value - (left + right) / 2, scrollY: (FREE.top + high / 2) / value - (top + bottom) / 2 }, captureUpdate: lib.CaptureUpdateAction.NEVER });
}

export default function DrawTogether({ board }: { readonly board: ExcalidrawImperativeAPI | null }) {
  const t = useWords(), { client } = useDaemon();
  const [words, setWords] = useState(''), [stage, setStage] = useState<Stage>('quiet'), [said, setSaid] = useState(''), [played, setPlayed] = useState<Played | null>(null);
  const running = useRef<AbortController | null>(null), live = useRef({ t, client }); live.current = { t, client };
  useEffect(() => () => running.current?.abort(), []);

  const draw = useCallback(async (wish: string): Promise<void> => {
    if (!board || running.current || !wish.trim()) return;
    const own = running.current = new AbortController(), say = live.current.t;
    setStage('thinking'); setSaid(''); setPlayed(null);
    try {
      const lib = await library(), seen = await seenNow(board, lib, board.getFiles() as never);
      const answer = await askSteps(live.current.client, { text: wish.trim(), ...seen }, own.signal);
      if (own.signal.aborted) { setWords(wish); return; }
      if (!answer?.ok) { setWords(wish); setSaid(say(whyNot(answer))); return; }
      setStage('drawing');
      const done = await drawByHand(board, lib, answer.ops, { measure }, own.signal, (fresh) => intoView(board, lib, fresh));
      setPlayed(done.drawn || done.changed ? done : null);
      setSaid(done.stopped ? '' : `${answer.say}${done.refused ? ` ${say('Some of it could not be drawn.')}` : ''}`);
      setWords('');
    } catch {
      setWords(wish);
      if (!own.signal.aborted) setSaid(say(whyNot(null)));
    } finally { running.current = null; setStage('quiet'); }
  }, [board]);

  // Opened from the chat: the wish is drawn at once.
  useEffect(() => { if (board) { const wish = takeWish(); if (wish) void draw(wish); } }, [board, draw]);

  const busy = stage !== 'quiet', field = 'h-11 min-w-0 flex-1 rounded-lg border border-input px-3 text-sm max-sm:text-base';
  const round = 'flex h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-lg disabled:opacity-40';
  return (
    <form data-el="draw.together" className="relative z-10 min-w-0 flex-[3] max-sm:basis-full" onSubmit={(event) => { event.preventDefault(); void draw(words); }} onKeyDown={(event) => { if (event.key === 'Escape' && running.current) { event.stopPropagation(); running.current.abort(); } }}>
      {/* In the middle, and never in the way of a press: the package keeps its size and one-step-back buttons in the corner below. */}
      {said && !busy && <p role="status" data-el="draw.together.said" className="pointer-events-none absolute bottom-full left-1/2 mb-6 line-clamp-2 w-max max-w-[60%] -translate-x-1/2 rounded-md border border-border bg-popover px-3 py-1.5 text-[13px] text-popover-foreground shadow-sm">{said}</p>}
      {/* Two buttons with names of their own: one that turned into the other during the press would send at once. */}
      <div className="flex items-center gap-2">
        {busy
          ? <p role="status" data-el="draw.together.busy" className={`${field} flex items-center gap-2 bg-muted text-muted-foreground`}><LoaderCircle aria-hidden strokeWidth={1.75} className="size-4 shrink-0 animate-spin motion-reduce:animate-none" /><span className="truncate">{t(stage === 'thinking' ? 'The AI is thinking about the drawing…' : 'The AI is drawing. You can draw too.')}</span></p>
          : <input data-el="draw.together.words" value={words} maxLength={4000} onChange={(event) => { setWords(event.target.value); setSaid(''); }} aria-label={t('What should the AI draw here?')} placeholder={t('What should the AI draw here?')}
            onKeyDown={(event) => { if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault(); }}
            className={`${field} bg-background outline-none focus-visible:ring-2 focus-visible:ring-ring`} />}
        {busy
          ? <button key="stop" type="button" data-el="draw.together.stop" className={`${round} border border-border bg-background px-3 text-sm font-medium`} onClick={() => running.current?.abort()}><Square aria-hidden className="size-3.5 fill-current" />{t('Stop drawing')}</button>
          : <button key="send" type="submit" data-el="draw.together.send" aria-label={t('Draw it')} title={t('Draw it')} disabled={!board || !words.trim()} className={`${round} bg-primary text-primary-foreground`}><ArrowUp aria-hidden strokeWidth={1.75} className="size-4" /></button>}
        {played && !busy && <button type="button" data-el="draw.together.undo" aria-label={t('Take back what the AI drew')} title={t('Take back what the AI drew')} className={`${round} border border-border bg-background px-3 text-sm font-medium`} onClick={() => { played.undo(); setPlayed(null); setSaid(''); }}><Undo2 aria-hidden strokeWidth={1.75} className="size-4" /><span className="max-sm:hidden">{t('Take back what the AI drew')}</span></button>}
      </div>
    </form>
  );
}
