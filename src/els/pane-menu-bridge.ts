// DESKTOP-PANE-SPLIT (대표 12-03 «herdr 처럼 오른쪽 클릭 split · 창 경계를 끌면 사이즈 조절 — els 와 데스크톱에») — the handshake
// between the desktop app's main process (apps/desktop/src/pane-context-menu.ts · a NATIVE menu) and the terminal page it
// shows (apps/pwa/src/components/terminal/pane-split-state.ts). There is no preload, so both sides talk through page globals
// the main process reads and writes with webContents.executeJavaScript:
//
//   1. On every page load the main process sets `window[NATIVE_PANE_MENU_FLAG] = true` («I draw the pane menu»).
//      A page without the flag (a browser, an older desktop build) draws its own menu instead — never no menu.
//   2. The page's right-click on a pane stores the menu's context in `window[PANE_MENU_REQUEST]` and lets the event through.
//   3. Electron's `context-menu` event: the main process takes (reads + clears) the request, builds the native menu from
//      paneMenuItems, and on a click dispatches `PANE_MENU_EVENT` on the page's window with the pick.
//
// No imports beyond a type: the desktop main process bundles this file.

import type { PaneMenuAction, PaneMenuContext } from './pane-menu-items';

export const NATIVE_PANE_MENU_FLAG = '__elanousNativePaneMenu';
export const PANE_MENU_REQUEST = '__elanousPaneMenuRequest';
export const PANE_MENU_EVENT = 'elanous:pane-menu';

/** What the page leaves for the main process: which pane was clicked (`token` ties the pick back to this one click). */
export interface PaneMenuRequest extends PaneMenuContext {
  readonly token: string;
  readonly pane: string;
}

export interface PaneMenuPick {
  readonly token: string;
  readonly pane: string;
  readonly action: PaneMenuAction;
}

const ACTIONS: readonly PaneMenuAction[] = ['split-right', 'split-down', 'close', 'rename'];

/** Read a request back fail-closed (it crossed a process boundary as JSON): anything malformed = no pane menu. */
export function parsePaneMenuRequest(raw: unknown): PaneMenuRequest | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const one = raw as Record<string, unknown>;
  if (typeof one.token !== 'string' || !one.token || typeof one.pane !== 'string' || !one.pane) return null;
  const flags = ['canSplitRight', 'canSplitDown', 'canRename', 'canClose'] as const;
  if (flags.some((flag) => typeof one[flag] !== 'boolean')) return null;
  return {
    token: one.token, pane: one.pane,
    canSplitRight: one.canSplitRight as boolean, canSplitDown: one.canSplitDown as boolean,
    canRename: one.canRename as boolean, canClose: one.canClose as boolean,
  };
}

export function parsePaneMenuPick(raw: unknown): PaneMenuPick | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const one = raw as Record<string, unknown>;
  if (typeof one.token !== 'string' || !one.token || typeof one.pane !== 'string' || !one.pane) return null;
  if (!ACTIONS.includes(one.action as PaneMenuAction)) return null;
  return { token: one.token, pane: one.pane, action: one.action as PaneMenuAction };
}

/** Script the main process runs on each page load. */
export const announceNativePaneMenuScript = (): string => `window[${JSON.stringify(NATIVE_PANE_MENU_FLAG)}] = true; true;`;

/** Script that returns the pending request and clears it (one right-click = one menu). */
export const takePaneMenuRequestScript = (): string => {
  const key = JSON.stringify(PANE_MENU_REQUEST);
  return `(() => { const r = window[${key}] ?? null; window[${key}] = null; return r; })()`;
};

/** Script that hands a pick back to the page. JSON.stringify keeps the pane id a string literal (no injection). */
export const dispatchPaneMenuPickScript = (pick: PaneMenuPick): string =>
  `window.dispatchEvent(new CustomEvent(${JSON.stringify(PANE_MENU_EVENT)}, { detail: ${JSON.stringify(pick)} })); true;`;
