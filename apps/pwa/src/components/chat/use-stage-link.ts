'use client';

// DESKTOP-ELAN-STAGE ⇄ Work — the page-side hooks of lib/stage-link.ts.

import { useSyncExternalStore } from 'react';
import { isDesktopUserAgent } from '@/lib/desktop-menu-tree';
import { isStageEmbed, stageEmbedQuery } from '@/lib/stage-link';

const subscribe = (): (() => void) => () => {};

/** The page is the Work board the stage embeds beside its tiles (?embed=stage). */
export function useIsStageEmbed(): boolean {
  return useSyncExternalStore(subscribe, () => isStageEmbed(window.location.search, stageEmbedQuery()), () => false);
}

/** The page runs inside the desktop app (its links go out as console lines the desktop relays). */
export function useIsDesktopApp(): boolean {
  return useSyncExternalStore(subscribe, () => isDesktopUserAgent(navigator.userAgent), () => false);
}
