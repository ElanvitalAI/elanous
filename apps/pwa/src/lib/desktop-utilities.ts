'use client';

// DESKTOP-UTILITIES-MENU — the PWA side of the utility registry (graphs/policies/desktop-utilities.yaml): load it, keep
// the folders a person picked (per device), and ask the desktop shell for a folder. Rules live in
// src/maturity/desktop-utilities.ts; this file only adds the browser bits.
// ⛔ Nothing here reads `window` during render (static export · hydration).

import { useEffect, useState } from 'react';
import { parse } from 'yaml';
import registryPack from '../../../../graphs/policies/desktop-utilities.yaml';
import { listFolders } from './folder-list';
import { parseDesktopUtilities, type DesktopUtilities } from '../../../../src/maturity/desktop-utilities';

/** The registry as the bundler hands it over: webpack gives the YAML text (asset/source), bun test the parsed object. */
export function loadDesktopUtilities(raw: unknown): DesktopUtilities {
  return parseDesktopUtilities(typeof raw === 'string' ? parse(raw) : raw);
}

export const DESKTOP_UTILITIES: DesktopUtilities = loadDesktopUtilities(registryPack);

const FOLDER_KEY = (key: string) => `elanous.utility.folder.${key}`;
export const UTILITY_FOLDERS_EVENT = 'elanous:utility-folders';
/** The desktop shell answers `elanous://pick-folder?key=` with this event: detail = { key, path } (path null = cancelled). */
export const DESKTOP_FOLDER_PICKED_EVENT = 'elanous-desktop-folder';

export function readUtilityFolder(key: string): string | undefined {
  try { return window.localStorage.getItem(FOLDER_KEY(key)) ?? undefined; } catch { return undefined; }
}

export function writeUtilityFolder(key: string, path: string | null): void {
  try {
    if (path) window.localStorage.setItem(FOLDER_KEY(key), path);
    else window.localStorage.removeItem(FOLDER_KEY(key));
  } catch { /* storage blocked: the choice lasts for this window only */ }
  try { window.dispatchEvent(new Event(UTILITY_FOLDERS_EVENT)); } catch { /* SSR */ }
}

/** Every picked folder the registry asks for, re-read when one changes. */
export function useUtilityFolders(registry: DesktopUtilities = DESKTOP_UTILITIES): Record<string, string | undefined> {
  const [folders, setFolders] = useState<Record<string, string | undefined>>({});
  useEffect(() => {
    const keys = [...new Set(registry.utilities.flatMap((u) => u.needs.flatMap((n) => (n.kind === 'folder' ? [n.key] : []))))];
    const read = () => setFolders(Object.fromEntries(keys.map((key) => [key, readUtilityFolder(key)])));
    read();
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
    window.addEventListener(UTILITY_FOLDERS_EVENT, read);
    window.addEventListener('storage', read);
    return () => { window.removeEventListener(UTILITY_FOLDERS_EVENT, read); window.removeEventListener('storage', read); };
  }, [registry]);
  return folders;
}

/**
 * Ask the desktop shell for a folder (native dialog). Resolves with the path, or null when cancelled or when this is not
 * the desktop window (the page then offers a path field instead).
 */
export function pickFolderFromShell(key: string, timeoutMs = 120_000): Promise<string | null> {
  return new Promise((resolve) => {
    if (typeof window === 'undefined') { resolve(null); return; }
    let done = false;
    const finish = (value: string | null) => {
      if (done) return;
      done = true;
      window.removeEventListener(DESKTOP_FOLDER_PICKED_EVENT, onPicked as EventListener);
      clearTimeout(timer);
      resolve(value);
    };
    const onPicked = (event: CustomEvent<{ key?: string; path?: string | null; there?: boolean }>) => {
      if (event.detail?.key !== key) return;
      // This page lies over the app of another computer: the person means the folders of the computer the page comes from.
      if (event.detail.there) { clearTimeout(timer); window.removeEventListener(DESKTOP_FOLDER_PICKED_EVENT, onPicked as EventListener); void listFolders().then(finish); }
      else finish(typeof event.detail.path === 'string' && event.detail.path ? event.detail.path : null);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    window.addEventListener(DESKTOP_FOLDER_PICKED_EVENT, onPicked as EventListener);
    // The shell denies the window and answers with the event (main.ts setWindowOpenHandler).
    window.open(`elanous://pick-folder?key=${encodeURIComponent(key)}&list=1`);
  });
}
