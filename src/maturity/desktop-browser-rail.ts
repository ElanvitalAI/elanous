// DESKTOP-BROWSER-RAIL (대표 12-06 16:5x «Browser 를 사이드 메뉴에서도 선택 가능하게 — 팝업 브라우저도 있지만 메인 탭(칸)에서
// 바로 보여 주는 것도» · DESKTOP-SHELL-REDESIGN §5h · ELANOUS-BROWSER §11).
// The left rail's «Browser» item (graphs/policies/desktop-menu-tree.yaml · action: open-browser) shows the built-in browser
// as a cell of the main area. It never makes a second browser: the cell, the right panel and the pop-out window are the
// same BrowserPane view (tabs · history · sign-in). The rail only asks the cells page; the page asks the desktop main over
// the cells wire (apps/desktop/src/cell-host.ts «elanous-cells open browser»), which opens it, or docks it back from its
// own window.
//
// The rail lives in the sidebar, the cells on the cells page (the rail item's route). A click on another screen leaves a
// one-shot request in this window's storage and goes to the cells page; the page takes it once its cells are up. A click
// on the cells page itself also fires BROWSER_RAIL_EVENT so the page acts at once.
// Pure — no React, no Electron: SidebarNav, CellShell and the sim scene call it.

import { BROWSER_CELL_ID, focusCell, type CellState } from './desktop-cell-layout';

/** The window event the rail fires on the cells page. */
export const BROWSER_RAIL_EVENT = 'elanous:rail-browser';
/** The one-shot request key (this window's session storage). */
export const BROWSER_RAIL_REQUEST_KEY = 'elanous.cells.rail-browser';

interface RequestStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

/** The rail asks for the browser (kept until the cells page takes it). */
export function requestRailBrowser(storage: RequestStorage | null): void {
  try { storage?.setItem(BROWSER_RAIL_REQUEST_KEY, 'open'); } catch { /* the page then opens on its own focus */ }
}

/** The cells page takes the request once (and clears it). */
export function takeRailBrowserRequest(storage: RequestStorage | null): boolean {
  try {
    const value = storage?.getItem(BROWSER_RAIL_REQUEST_KEY) ?? null;
    if (value === null || value === '') return false;
    if (storage?.removeItem) storage.removeItem(BROWSER_RAIL_REQUEST_KEY); else storage?.setItem(BROWSER_RAIL_REQUEST_KEY, '');
    return value === 'open';
  } catch { return false; }
}

export interface RailBrowserStep {
  /** The cells after the click (the browser focused when it is already a docked cell). */
  readonly state: CellState;
  /** The line to the desktop main, or null (nothing to open: the cell is already there). */
  readonly line: 'open browser' | null;
  /** True until the browser cell shows up docked — then it takes the focus (settleRailBrowser). */
  readonly awaitingFocus: boolean;
}

/**
 * A rail click on the cells page. Browser already a docked cell with a page → focus it. Closed, empty or popped out →
 * ask main to open it (main docks a popped-out browser back: same view, same partition) and focus it when it arrives.
 */
export function railBrowserRequest(state: CellState): RailBrowserStep {
  const cell = state.cells.find((c) => c.id === BROWSER_CELL_ID);
  if (cell && !cell.poppedOut && !cell.empty) return { state: focusCell(state, BROWSER_CELL_ID), line: null, awaitingFocus: false };
  return { state, line: 'open browser', awaitingFocus: true };
}

/** After main's answer folds into the cells: the browser arrived docked → it takes the focus (once). */
export function settleRailBrowser(state: CellState, awaitingFocus: boolean): { readonly state: CellState; readonly awaitingFocus: boolean } {
  if (!awaitingFocus) return { state, awaitingFocus };
  const cell = state.cells.find((c) => c.id === BROWSER_CELL_ID);
  if (!cell || cell.poppedOut) return { state, awaitingFocus };
  return { state: focusCell(state, BROWSER_CELL_ID), awaitingFocus: false };
}

/**
 * DESKTOP-BROWSER-SKEW (대표 12-07 23:4x minih: Terminal mode «Browser» did nothing — the right column kept chat + an empty
 * side strip). The web app comes from the daemon and can be newer than the desktop app: the installed desktop
 * (0.4.8-dev.0, built before #43071) has no cells wire, so «elanous-cells open browser» went nowhere. A desktop main that
 * speaks the wire answers the page's «hello» with an `elanous:cells-native` event (RightPanel.pushCells); without that
 * answer the page uses the older desktop's own line — the chat browser widget's «expand», which opens its side browser.
 */
export const OLD_DESKTOP_BROWSER_LINE = 'elanous-browser-widget {"kind":"expand"}';

/**
 * The console lines that open the browser. Main answered the hello → the cells wire alone. No answer (yet) → the cells line
 * AND the older desktop's line: an older main ignores the first and opens its side browser on the second; a current main
 * whose answer is still in flight opens the browser in its cell on the first, and the second only shows that same browser
 * (expandFromWidget leaves the host as it is) — so the click is never dead and never lands in the wrong place.
 */
export function browserOpenConsoleLines(mainSpeaksCells: boolean): readonly string[] {
  return mainSpeaksCells ? ['elanous-cells open browser'] : ['elanous-cells open browser', OLD_DESKTOP_BROWSER_LINE];
}
