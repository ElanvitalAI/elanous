'use client';

// DESKTOP-WORK-RIGHT-TAB — «Reveal in Finder / Explorer» and «Open with default app» on the Work page's artifact preview,
// only when the page runs inside the desktop app's right panel (?embed=desktop). A click navigates to elanous-work://…;
// the desktop cancels that navigation, checks the path and acts (apps/desktop/src/right-panel.ts). Its answer, when there is
// one, comes back as an `elanous:desktop-note` event and shows here as one line.

import { useEffect, useState, useSyncExternalStore } from 'react';
import { desktopWorkActionUrl, isDesktopEmbed, revealLabel } from '@/lib/desktop-work-embed';
import { debugLog } from '@/lib/debug';

const subscribe = (): (() => void) => () => {};

/** The page runs in the desktop's Work tab (static export: the server snapshot is false, the client reads the URL). */
export function useIsDesktopEmbed(): boolean {
  return useSyncExternalStore(subscribe, () => isDesktopEmbed(window.location.search), () => false);
}

export function DesktopArtifactActions({ path }: { path: string | null | undefined }) {
  const embedded = useIsDesktopEmbed();
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    if (!embedded) return;
    const onNote = (e: Event) => setNote((e as CustomEvent<{ text?: string }>).detail?.text ?? null);
    window.addEventListener('elanous:desktop-note', onNote);
    return () => window.removeEventListener('elanous:desktop-note', onNote);
  }, [embedded]);
  useEffect(() => { setNote(null); }, [path]);
  if (!embedded || !path) return null;
  const go = (action: 'reveal' | 'open') => {
    setNote(null);
    debugLog('work.artifact.desktop', { action });
    window.location.href = desktopWorkActionUrl(action, path);
  };
  return (
    <>
      <button type="button" data-elanous-work-reveal onClick={() => go('reveal')} className="rounded-md border border-border px-2 py-0.5 hover:bg-muted">
        {revealLabel(typeof navigator === 'undefined' ? '' : navigator.platform)}
      </button>
      <button type="button" data-elanous-work-open onClick={() => go('open')} className="rounded-md border border-border px-2 py-0.5 hover:bg-muted">
        Open with default app
      </button>
      {note && <span role="status" className="truncate text-muted-foreground">{note}</span>}
    </>
  );
}
