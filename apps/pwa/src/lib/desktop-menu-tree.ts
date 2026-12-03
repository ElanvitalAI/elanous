'use client';

// DESKTOP-MENU-TREE-V1 — the PWA shell inside the desktop window reads graphs/policies/desktop-menu-tree.yaml: which rail
// items, chrome pieces and conversations a normal user sees. The rules are in src/maturity/desktop-menu-tree.ts; this
// file loads the policy, tells the desktop window from a browser tab, and keeps the Settings «advanced» flag.
// ⛔ Nothing here reads `window` during render (static export · hydration): the hook starts as «not desktop» and settles
// in an effect, so the first paint is the plain web shell.

import { useEffect, useState } from 'react';
import { parse } from 'yaml';
import menuTreePack from '../../../../graphs/policies/desktop-menu-tree.yaml';
import { parseDesktopMenuTree, type DesktopMenuTree } from '../../../../src/maturity/desktop-menu-tree';
import { NAV_PREFS_EVENT, readFlag, writeFlag } from '@/components/shell/nav-visibility-prefs';
import { ROOMS_ENTERPRISE_KEY } from './rooms-client';

/** The policy as the bundler hands it over: webpack gives the YAML text (asset/source), bun test the parsed object. */
export function loadDesktopMenuTree(raw: unknown): DesktopMenuTree {
  return parseDesktopMenuTree(typeof raw === 'string' ? parse(raw) : raw);
}

export const DESKTOP_MENU_TREE: DesktopMenuTree = loadDesktopMenuTree(menuTreePack);

/** Settings → Advanced «Show advanced and admin tools» (this device). */
export const DESKTOP_ADVANCED_KEY = 'elanous.desktop.advanced';

/** The desktop app's window runs Electron; its user agent names it. A browser tab never does. */
export function isDesktopUserAgent(userAgent: string): boolean {
  return /\bElectron\//.test(userAgent);
}

export interface DesktopShellState {
  readonly desktop: boolean;
  readonly advanced: boolean;
  /** The viewer belongs to an enterprise space (remembered by the Rooms screen · ROOMS-PWA-VIEW). */
  readonly enterprise: boolean;
}

/** Set by the Rooms screen when the daemon lists an `org:` space for the viewer. */
export const DESKTOP_ENTERPRISE_KEY = ROOMS_ENTERPRISE_KEY;

export function useDesktopShell(): DesktopShellState {
  const [state, setState] = useState<DesktopShellState>({ desktop: false, advanced: false, enterprise: false });
  useEffect(() => {
    const read = () => setState({
      desktop: typeof navigator !== 'undefined' && isDesktopUserAgent(navigator.userAgent ?? ''),
      advanced: readFlag(DESKTOP_ADVANCED_KEY),
      enterprise: readFlag(DESKTOP_ENTERPRISE_KEY),
    });
    read();
    // Renderers without a window (tests, prerender) keep the first answer.
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
    window.addEventListener(NAV_PREFS_EVENT, read);
    window.addEventListener('storage', read);
    return () => { window.removeEventListener(NAV_PREFS_EVENT, read); window.removeEventListener('storage', read); };
  }, []);
  return state;
}

export function writeDesktopAdvanced(on: boolean): void {
  writeFlag(DESKTOP_ADVANCED_KEY, on);
}
