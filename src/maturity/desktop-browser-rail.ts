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
/** The cells page says whether the browser is its whole page now (detail: true | false) — the menu marks Browser then. */
export const BROWSER_PAGE_EVENT = 'elanous:browser-page';
/** The app's side window asks for the browser as a full page («전체로 보기» · apps/desktop/src/right-panel.ts). */
export const BROWSER_FULL_REQUEST_EVENT = 'elanous:browser-full-request';
/** main → page: «Put beside» was pressed in the browser's bar while it was the page (or a cell): it goes to the side of the mode one came from. */
export const BROWSER_BESIDE_EVENT = 'elanous:browser-beside';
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
 * `mainReported` false: main has not said yet what is open, so the kept cells are not believed and it is asked.
 */
export function railBrowserRequest(state: CellState, mainReported = true): RailBrowserStep {
  if (mainReported && browserDocked(state)) return { state: focusCell(state, BROWSER_CELL_ID), line: null, awaitingFocus: false };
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
export function browserOpenConsoleLines(mainSpeaksCells: boolean, host: 'cell' | 'side' = 'cell', main: BrowserOpenMain = {}): readonly string[] {
  if (host === 'side') {
    // DESKTOP-TERMINAL-MODE-BROWSER-SIDE — the right side place. A main that said it reads «side» gets that line alone.
    if (main.opensSide) return ['elanous-cells open browser side'];
    // A main that speaks the cells wire but not «side» (built before this change) whose browser is hosted in its cell (it
    // reports a browser open or popped out only when the cell hosts it): it ignores «side», and its widget «expand» keeps
    // the host, so a popped-out browser would stay out. No line that main reads moves the host to the side — the cell line
    // is the one it acts on to bring that same browser back into the window (docks it back · never a dead click).
    if (mainSpeaksCells && main.browserInCell) return ['elanous-cells open browser'];
    // Any other main: a main that does not know «side» ignores the first line and opens its side browser on the second
    // (the same place); a main that reads «side» takes the first, and the second only shows that same browser.
    return ['elanous-cells open browser side', OLD_DESKTOP_BROWSER_LINE];
  }
  return mainSpeaksCells ? ['elanous-cells open browser'] : ['elanous-cells open browser', OLD_DESKTOP_BROWSER_LINE];
}

/** What the page knows about the desktop main when it opens the browser at the side (its last `elanous:cells-native`). */
export interface BrowserOpenMain {
  /** Main said it reads «open browser side» (`opensSide: true`). */
  readonly opensSide?: boolean;
  /** Main reported the browser open or popped out on the cells wire — it is hosted in main's cell. */
  readonly browserInCell?: boolean;
}

/**
 * DESKTOP-BROWSER-FULL (polish goal · Figma xq2JyLt9… 13:45 · 11:75 · 대표 12-08) — the rail's 🌐 fills the window with the
 * browser alone. It is a view over the cells, never a change to them: the person's cells (focus · strip · sizes · grid) are
 * kept as they were and come back as they were when the previous mode (Chat or Terminal) returns; the browser is the same
 * BrowserPane view (its tabs stay). Only the rail enters it; each mode's own way to open the browser at the side (the cells'
 * Browser button · ⌘⇧B · the chat browser widget) is unchanged.
 */
export interface BrowserFull {
  readonly on: boolean;
  /** The browser has shown docked while full — from then on its closing (or popping out) ends the full view. */
  readonly sawOpen: boolean;
}
export const BROWSER_FULL_OFF: BrowserFull = { on: false, sawOpen: false };

export type BrowserFullEvent =
  /** `docked`: the browser is already a docked cell with a page (it showed — closing it now ends the full view). */
  | { readonly kind: 'rail'; readonly docked: boolean }
  /** Any mode action (Chat · Terminal · Back · Ctrl+` · split · new chat): the previous mode returns. */
  | { readonly kind: 'mode' }
  /** Main's report over the cells wire. */
  | { readonly kind: 'native'; readonly browserOpen: boolean; readonly poppedOut: boolean };

export function browserFullStep(full: BrowserFull, event: BrowserFullEvent): BrowserFull {
  switch (event.kind) {
    case 'rail': return full.on ? (event.docked && !full.sawOpen ? { on: true, sawOpen: true } : full) : { on: true, sawOpen: event.docked };
    case 'mode': return BROWSER_FULL_OFF;
    case 'native': {
      if (!full.on) return full;
      const docked = event.browserOpen && !event.poppedOut;
      if (docked) return full.sawOpen ? full : { on: true, sawOpen: true };
      // Closed (⌘⇧B · the cell's ✕) or popped out after it showed: nothing left to fill the window with → back to the mode.
      // Before it ever showed (main's first answer may still say «closed» while it opens): stay and wait.
      return full.sawOpen ? BROWSER_FULL_OFF : full;
    }
  }
}

/**
 * The cells the page lays out while full: the browser alone, focused, in the focus view (an empty or not-yet-open browser
 * still gets the whole box — its place says «Browser» until a page shows). The person's own cells are not touched.
 */
export function browserFullState(state: CellState): CellState {
  const browser = state.cells.find((c) => c.id === BROWSER_CELL_ID);
  const { empty: _empty, poppedOut: _poppedOut, ...cell } = browser ?? { id: BROWSER_CELL_ID, kind: 'browser' as const };
  return { cells: [cell], focus: BROWSER_CELL_ID, companion: null, stripTop: [], view: 'focus', sizes: state.sizes, driving: null };
}

/**
 * While full, main's reports still fold into the person's cells (the browser becomes a cell, a closed one leaves) — but the
 * focus stays where the person left it: the browser that showed up goes to the head of the strip, not into the focus. So
 * the mode the person returns to has the layout it had (DESKTOP-BROWSER-FULL «레이아웃 보존»).
 */
/** The browser is a docked cell with a page right now (what the rail's full view starts from). */
export function browserDocked(state: CellState | null): boolean {
  const cell = state?.cells.find((c) => c.id === BROWSER_CELL_ID);
  return !!cell && !cell.poppedOut && !cell.empty;
}

export function keepCellsWhileFull(before: CellState, after: CellState): CellState {
  if (after === before) return after;
  const has = (id: string | null): id is string => !!id && after.cells.some((c) => c.id === id);
  if (!has(before.focus) || after.focus === before.focus) return after;
  const moved = after.focus;
  return {
    ...after,
    focus: before.focus,
    companion: has(before.companion) ? before.companion : null,
    stripTop: [...(moved && moved !== before.focus ? [moved] : []), ...after.stripTop.filter((id) => id !== before.focus && id !== moved)],
  };
}

/**
 * DESKTOP-BROWSER-FULL — the full view's browser request until main answers it. Each request has an id unique across
 * pages (this page's nonce + a counter · «elanous-cells request <id>»); a main that numbers requests echoes the id it last
 * acted on as `browser.answered` (''= none yet). Only the docked report carrying THIS id ends the request — any number of
 * «closed» reports before it, an answer left over from another page, or a browser the person opened (⌘⇧B · another id)
 * never end it early; that last one follows the normal focus rule. Main reports an answer once (then '' again), so a
 * browser opened after it is never taken for it. An older main (no `answered`) cannot tell answers apart: no focus is
 * kept for the request there — a late open may take the focus (edge · Terra #44174 r7).
 */
export interface FullRequest {
  /** The outstanding request ids (each rail click before an answer adds one · Terra #44174 r8); the newest is last. */
  readonly ids: readonly string[];
}

export function fullRequestStep(req: FullRequest | null, report: { readonly docked: boolean; readonly answered?: string }): { keep: boolean; next: FullRequest | null } {
  if (!req || req.ids.length === 0) return { keep: false, next: null };
  if (report.answered !== undefined) {
    if (report.docked && req.ids.includes(report.answered)) {
      const ids = req.ids.filter((id) => id !== report.answered);
      return { keep: true, next: ids.length ? { ids } : null };
    }
    return { keep: !report.docked, next: req };
  }
  return { keep: false, next: null };
}

/** One more rail request: its own id, added to the outstanding ones. */
export function addFullRequest(req: FullRequest | null, id: string): FullRequest {
  return { ids: [...(req?.ids ?? []), id] };
}

/** A request id no other page of this desktop shares: a per-page nonce and the page's own counter. */
export function fullRequestId(nonce: string, n: number): string {
  return `${nonce}-${n}`;
}
