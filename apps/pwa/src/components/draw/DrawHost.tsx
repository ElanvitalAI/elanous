'use client';

// DRAW-INTO-THE-CHAT — where the drawing sheet stands: once in the shell, over every page. It is loaded when the first drawing opens.
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import { browserWidgetLine } from '@/lib/browser-activity';
import { attachDrawing, hostDrawings, openDrawing, type DrawJob } from '@/lib/draw/open-drawing';
import { takePicture } from '@/lib/draw/take-area';
import { askWhereTo, shareRequestOf } from '@/lib/share-into';
import { useWords } from '@/lib/screen-words';

const DrawSheet = lazy(() => import('./DrawSheet').then((one) => ({ default: one.DrawSheet })));
const AreaPick = lazy(() => import('./AreaPick').then((one) => ({ default: one.AreaPick })));
/** The desktop's own «Capture a Part» hands its picture over; the page writes back by taking the event. */
export const DRAW_ON_EVENT = 'elanous:draw-on';
/** Told when the sheet is closed: the desktop then shows where the captured picture lies (its files-pane-model.ts). */
export const DRAW_OVER_EVENT = 'elanous:draw-over';

type Shown = { readonly at: 'area'; readonly job: DrawJob; readonly picture: Blob } | { readonly at: 'sheet'; readonly job: DrawJob };

export function DrawHost() {
  const t = useWords(), [shown, setShown] = useState<Shown | null>(null), now = useRef(shown); now.current = shown;
  // Whoever asked is told when the page goes away with the sheet: the next press opens one again.
  useEffect(() => () => { now.current?.job.done(null); }, []);
  useEffect(() => hostDrawings((job) => {
    if (!job.ask.area) { setShown({ at: 'sheet', job }); return; }
    void takePicture().then((taken) => {
      if ('picture' in taken) { setShown({ at: 'area', job, picture: taken.picture }); return; }
      if (taken.why !== 'closed') toast.error(t(taken.why === 'secret-page' ? 'A screen with your keys is never captured.' : 'The screen could not be captured. Try again.'));
      job.done(null);
    });
  }), [t]);
  useEffect(() => {
    const draw = (event: Event): void => {
      const thing = shareRequestOf((event as CustomEvent<unknown>).detail)?.items[0];
      if (!thing?.file) return;
      event.preventDefault();
      void openDrawing({ on: { picture: thing.file, name: thing.file.name }, fresh: true }).then((made) => {
        // Without a chat on the page the person picks where it goes.
        if (made && !attachDrawing(made.file)) askWhereTo({ items: [{ kind: 'picture', title: made.file.name, file: made.file }] });
      });
    };
    window.addEventListener(DRAW_ON_EVENT, draw);
    return () => window.removeEventListener(DRAW_ON_EVENT, draw);
  }, []);
  // A page of the built-in browser stands in front of ours: it steps aside while something is drawn.
  const open = shown !== null;
  useEffect(() => {
    if (!open) return;
    console.log(browserWidgetLine('cover'));
    return () => { console.log(browserWidgetLine('uncover')); window.dispatchEvent(new Event(DRAW_OVER_EVENT)); };
  }, [open]);
  if (!shown) return null;
  const { job } = shown, over = (file: File | null): void => { setShown(null); job.done(file ? { file } : null); };
  // Last in the document: the strip that moves the window lies in the page below, and the later one wins.
  return createPortal(<Suspense fallback={null}>
    {shown.at === 'area'
      ? <AreaPick picture={shown.picture} onClose={() => over(null)} onPart={(picture) => setShown({ at: 'sheet', job: { ...job, ask: { on: { picture }, fresh: true } } })} />
      : <DrawSheet key={job.id} ask={job.ask} onDone={over} />}
  </Suspense>, document.body);
}
