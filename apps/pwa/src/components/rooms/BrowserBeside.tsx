'use client';

// ROOMS-BROWSER-BESIDE — the person's own browser of the app, beside the talk. It is the one browser there is: the same tabs and the same sign-ins as in
// the cells and in the side panel. The page only keeps a place for it and says where that is, on the wire the cells already use (cell-native.ts).
import { useLayoutEffect, useRef } from 'react';
import { ChevronLeft } from 'lucide-react';
import { nativeLine, openBrowserLine } from '@/components/cells/cell-native';
import { Button } from '@/components/ui/button';
import { useWords } from '@/lib/screen-words';
import { parseNativeCellsState } from '../../../../../src/maturity/desktop-cell-layout';

const NOWHERE = JSON.stringify({ browser: null, files: null });

/** `covered`: something of the page stands over this place now. The browser is drawn above every page, so it steps aside meanwhile. */
export function BrowserBeside({ covered, readable, onLeave }: { covered: boolean; /** A bot may read this page when asked. */ readable: boolean; onLeave: () => void }) {
  const t = useWords();
  const box = useRef<HTMLDivElement>(null);
  const leave = useRef(onLeave);
  leave.current = onLeave;

  useLayoutEffect(() => {
    let shown = false;
    const onNative = (event: Event): void => {
      const native = parseNativeCellsState((event as CustomEvent).detail);
      if (!native) return;
      if (native.browser.open && !native.browser.poppedOut) shown = true;
      else if (shown) leave.current(); // it was closed, or moved into a window of its own, over there
    };
    window.addEventListener('elanous:cells-native', onNative);
    nativeLine('hello');
    openBrowserLine(false); // no answer yet: both ways, so an older app opens it at its own side
    return () => { window.removeEventListener('elanous:cells-native', onNative); nativeLine(`rects ${NOWHERE}`); };
  }, []);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    let said = '';
    const place = (): void => {
      const r = el.getBoundingClientRect();
      const at = covered || r.width <= 0 || r.height <= 0 ? NOWHERE : JSON.stringify({ browser: { x: r.left, y: r.top, width: r.width, height: r.height }, files: null });
      if (at !== said) { said = at; nativeLine(`rects ${at}`); }
    };
    place();
    const watch = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(place);
    watch?.observe(el);
    window.addEventListener('resize', place);
    return () => { watch?.disconnect(); window.removeEventListener('resize', place); };
  }, [covered]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-12 items-center gap-2 border-b border-border px-2 py-1">
        <Button type="button" variant="ghost" onClick={() => { nativeLine('close browser'); onLeave(); }}><ChevronLeft aria-hidden />{t('Back to the room')}</Button>
        <p className="min-w-0 truncate text-sm font-semibold">{t('Browser')}</p>
        <p data-el="room-browser.note" className="ml-auto hidden shrink-0 truncate text-xs text-muted-foreground xl:block">{t(readable ? 'Ask in the talk about «this page» and a bot reads it once' : 'Bots cannot see this page. Paste the part you want to ask about')}</p>
      </div>
      <div ref={box} data-el="room-browser" className="min-h-0 flex-1 bg-muted" />
    </div>
  );
}
