'use client';

// DESKTOP-UI-SCALE — applies the saved desktop UI scale (Settings → Display) to the root font size on launch, when the
// setting changes, and when the window crosses the small-window width. Desktop window only; the browser PWA is untouched.
import { useEffect } from 'react';
import { isDesktopUserAgent } from '@/lib/desktop-menu-tree';
import { applyUiScale, effectiveUiScale, readUiScale, safeLocalStorage, UI_SCALE_EVENT, uiScalePolicy } from '@/lib/ui-scale';

export function UiScaleBoot(): null {
  useEffect(() => {
    if (typeof navigator === 'undefined' || !isDesktopUserAgent(navigator.userAgent ?? '')) return undefined;
    if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;
    const policy = uiScalePolicy();
    // The scale Settings chose in this window (kept even when the storage refused the write).
    let chosen: number | undefined;
    const apply = () => applyUiScale(document.documentElement,
      effectiveUiScale(chosen ?? readUiScale(safeLocalStorage(), policy), window.innerWidth, policy));
    const onChosen = (event: Event) => { const d = (event as CustomEvent<unknown>).detail; chosen = typeof d === 'number' ? d : undefined; apply(); };
    // Only this setting's key (or a full clear) from another window counts; other keys never undo a choice made here.
    const onStorage = (event: Event) => {
      const key = (event as StorageEvent).key;
      if (key !== undefined && key !== null && key !== policy.storageKey) return;
      chosen = undefined; apply();
    };
    apply();
    if (typeof window.addEventListener !== 'function') return undefined;
    window.addEventListener(UI_SCALE_EVENT, onChosen);
    window.addEventListener('storage', onStorage);
    window.addEventListener('resize', apply);
    return () => {
      window.removeEventListener(UI_SCALE_EVENT, onChosen);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('resize', apply);
    };
  }, []);
  return null;
}
