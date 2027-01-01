'use client';

import { useCallback, useEffect, useState } from 'react';
import { DESKTOP_VIEW_EVENT, DESKTOP_VIEW_PARTS_EVENT, loadDesktopView, saveDesktopView, loadDesktopViewParts, saveDesktopViewParts, type DesktopView, type DesktopViewPart, type DesktopViewParts } from './desktop-view';

function localStorageOrNull(): Storage | null {
  try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; }
}

/** Share the choice between mounted desktop surfaces without remounting the workspace. */
export function useDesktopView(): readonly [DesktopView, (view: DesktopView) => void] {
  const [view, setView] = useState<DesktopView>('simple');
  useEffect(() => {
    setView(loadDesktopView(localStorageOrNull()));
    const changed = (event: Event) => {
      const value = (event as CustomEvent<unknown>).detail;
      if (value === 'simple' || value === 'full') setView(value);
    };
    window.addEventListener(DESKTOP_VIEW_EVENT, changed);
    return () => window.removeEventListener(DESKTOP_VIEW_EVENT, changed);
  }, []);
  const choose = useCallback((next: DesktopView) => {
    saveDesktopView(localStorageOrNull(), next);
    window.dispatchEvent(new window.CustomEvent(DESKTOP_VIEW_EVENT, { detail: next }));
  }, []);
  return [view, choose] as const;
}

/** ⌥⌘S (Ctrl+Alt+S) and the menu line «Switch Simple or Full View». Option turns the letter into another one on a Mac, so the key itself is asked. */
export const isDesktopViewKey = (event: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'code' | 'key'>): boolean =>
  (event.metaKey || event.ctrlKey) && event.altKey && !event.shiftKey && (event.code === 'KeyS' || event.key.toLowerCase() === 's');

export function useDesktopViewKey(on: boolean): void {
  const [view, choose] = useDesktopView();
  useEffect(() => {
    if (!on) return;
    const toggle = () => choose(view === 'simple' ? 'full' : 'simple');
    const key = (event: KeyboardEvent) => { if (isDesktopViewKey(event)) { event.preventDefault(); toggle(); } };
    window.addEventListener('keydown', key);
    window.addEventListener('elanous:desktop-view-toggle', toggle);
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('elanous:desktop-view-toggle', toggle); };
  }, [on, view, choose]);
}

export function useDesktopViewParts(): readonly [DesktopViewParts, (part: DesktopViewPart, shown: boolean) => void] {
  const [parts, setParts] = useState<DesktopViewParts>(() => loadDesktopViewParts(null));
  useEffect(() => {
    setParts(loadDesktopViewParts(localStorageOrNull()));
    const changed = (event: Event) => setParts((event as CustomEvent<DesktopViewParts>).detail);
    window.addEventListener(DESKTOP_VIEW_PARTS_EVENT, changed);
    return () => window.removeEventListener(DESKTOP_VIEW_PARTS_EVENT, changed);
  }, []);
  const choose = useCallback((part: DesktopViewPart, shown: boolean) => {
    const next = { ...loadDesktopViewParts(localStorageOrNull()), [part]: shown };
    saveDesktopViewParts(localStorageOrNull(), next);
    window.dispatchEvent(new window.CustomEvent(DESKTOP_VIEW_PARTS_EVENT, { detail: next }));
  }, []);
  return [parts, choose] as const;
}
