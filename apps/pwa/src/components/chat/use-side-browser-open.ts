'use client';

// DESKTOP-SIMPLE-MODE · DESKTOP-HTML-WIDGET-INLINE-RENDER — whether the desktop's side browser is open now: the window flag
// the desktop keeps current, re-read on its event (a card made later still knows). Shared by the browser widget and the HTML
// report card (which returns to its preview when the side browser closes · W4).

import { useSyncExternalStore } from 'react';
import { BROWSER_SIDE_EVENT, BROWSER_SIDE_FLAG, sideBrowserOpen } from '@/lib/browser-activity';

function subscribeSide(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const win = window;
  // The event's own { open } is the news; it is kept on the window flag so a card made later reads it too.
  const on = (e: Event) => {
    const open = (e as CustomEvent<{ open?: unknown }>).detail?.open;
    if (typeof open === 'boolean') (win as unknown as Record<string, unknown>)[BROWSER_SIDE_FLAG] = open;
    onChange();
  };
  win.addEventListener(BROWSER_SIDE_EVENT, on);
  return () => win.removeEventListener(BROWSER_SIDE_EVENT, on);
}

export function useSideBrowserOpen(): boolean {
  return useSyncExternalStore(subscribeSide, () => sideBrowserOpen(), () => false);
}
