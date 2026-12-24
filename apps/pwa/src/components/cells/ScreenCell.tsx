'use client';

// CHAT-OPENS-EVERY-SCREEN — one screen of the app beside the chat. It is the same page of the same origin, in a frame, so the
// conversation behind it stays mounted. Inside the frame the app draws no rail or top bar (useInScreenCell).
import { useSyncExternalStore } from 'react';
import type { CellSpec } from '@/lib/cell-layout';

const SCREEN_FRAME = 'data-elanous-screen';

export function ScreenCell({ cellId, screen }: { cellId: string; screen: NonNullable<CellSpec['screen']> }) {
  return <iframe src={`/app${screen.route}/`} title={screen.label} {...{ [SCREEN_FRAME]: cellId }} className="h-full w-full border-0 bg-background" />;
}

export function screenFrame(cellId: string): HTMLIFrameElement | null {
  return document.querySelector(`iframe[${SCREEN_FRAME}="${cellId}"]`);
}

function framedAsScreen(): boolean {
  try { return window.frameElement?.hasAttribute(SCREEN_FRAME) === true; } catch { return false; }
}

const never = () => () => {};
/** This page is shown in a screen cell. Read from the frame, so it holds when the page inside moves to another address. */
export function useInScreenCell(): boolean {
  return useSyncExternalStore(never, framedAsScreen, () => false);
}
