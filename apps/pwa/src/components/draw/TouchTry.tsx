'use client';

// FINGER-FIRST — «three strokes to try»: on a computer with a touch screen the person sees at once what the finger arrives as. macOS may hand a finger
// over as a finger, as a mouse or as scrolling, and only the first two draw. Counted here, kept nowhere.
import { useEffect, useState, type RefObject } from 'react';
import { useWords } from '@/lib/screen-words';

const NONE = { touch: 0, pen: 0, mouse: 0, scroll: 0 };
export type Arrived = typeof NONE;
export const arrivedWords = (seen: Arrived): string =>
  seen.touch ? 'Your finger arrives as a finger.' : seen.pen ? 'It arrives as a pen.' : seen.mouse ? 'It arrives as a mouse.' : seen.scroll ? 'It arrives as scrolling: the paper moves, nothing is drawn.' : 'Nothing has arrived yet.';

export function TouchTry({ over, onClose }: { over: RefObject<HTMLElement | null>; onClose: () => void }) {
  const t = useWords(), [seen, setSeen] = useState<Arrived>(NONE);
  useEffect(() => {
    const paper = over.current;
    if (!paper) return;
    const more = (key: keyof Arrived): void => setSeen((was) => ({ ...was, [key]: was[key] + 1 }));
    const down = (event: PointerEvent): void => more(event.pointerType === 'touch' || event.pointerType === 'pen' ? event.pointerType : 'mouse');
    const wheel = (): void => more('scroll');
    paper.addEventListener('pointerdown', down, true); paper.addEventListener('wheel', wheel, { capture: true, passive: true });
    return () => { paper.removeEventListener('pointerdown', down, true); paper.removeEventListener('wheel', wheel, true); };
  }, [over]);
  return (
    <div data-elanous-touch-try className="flex flex-wrap items-center gap-2 border-t border-border bg-muted p-2 pl-4 text-[13px]">
      <div className="min-w-0 flex-1">
        <p className="font-medium">{t('Three strokes to try with a finger')}</p>
        <p>{t('1. One line with one finger. 2. Move the paper with two fingers. 3. One line with your hand resting on the glass.')}</p>
        <p role="status" className="text-muted-foreground">{t(arrivedWords(seen))} {t('Finger {touch} · Pen {pen} · Mouse {mouse} · Scroll {scroll}', seen)}</p>
      </div>
      <button type="button" onClick={() => setSeen(NONE)} className="h-11 rounded-lg px-3 text-sm font-medium hover:bg-accent">{t('Start over')}</button>
      <button type="button" onClick={onClose} className="h-11 rounded-lg px-3 text-sm font-medium hover:bg-accent">{t('Done')}</button>
    </div>
  );
}
