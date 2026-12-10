'use client';

// DESKTOP-UI-SCALE — Settings → Display (desktop window only): text and UI size. Range, step, default and the storage
// key are graphs/policies/desktop-layout.yaml `ui_scale`; UiScaleBoot applies the value.
import { useEffect, useState } from 'react';
import { useDesktopShell } from '@/lib/desktop-menu-tree';
import { readUiScale, resetUiScale, safeLocalStorage, UI_SCALE_EVENT, uiScaleLabel, uiScalePolicy, writeUiScale } from '@/lib/ui-scale';

const announce = (scale: number) => {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') window.dispatchEvent(new CustomEvent(UI_SCALE_EVENT, { detail: scale }));
};

export function UiScaleCard() {
  const shell = useDesktopShell();
  const policy = uiScalePolicy();
  const [scale, setScale] = useState(policy.defaultScale);
  useEffect(() => {
    const read = () => setScale(readUiScale(safeLocalStorage(), policy));
    read();
    const onStorage = (event: Event) => {
      const key = (event as StorageEvent).key;
      if (key === undefined || key === null || key === policy.storageKey) read();
    };
    // Another desktop window changed it: follow.
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [policy]);
  if (!shell.desktop) return null;
  const set = (value: number) => { const next = writeUiScale(safeLocalStorage(), value, policy); setScale(next); announce(next); };
  // Reset always clears the saved key (also a garbage one that already reads as the default).
  const reset = () => { const next = resetUiScale(safeLocalStorage(), policy); setScale(next); announce(next); };
  return (
    <section aria-label="Display" data-el="ui-scale-card" className="rounded border border-border bg-card p-4">
      <h2 className="text-sm font-semibold">Display</h2>
      <label className="mt-2 flex items-center gap-3 text-sm">
        <span className="shrink-0">Text and UI size</span>
        <input type="range" data-el="ui-scale-input" aria-label="Text and UI size" min={policy.min} max={policy.max} step={policy.step}
          value={scale} onChange={(event) => set(Number(event.target.value))} className="min-w-0 flex-1" />
        <span data-el="ui-scale-value" className="w-14 shrink-0 text-right tabular-nums">{uiScaleLabel(scale)}</span>
        <button type="button" data-el="ui-scale-reset" onClick={reset} className="shrink-0 rounded border px-2 py-0.5 text-xs">Reset</button>
      </label>
    </section>
  );
}
