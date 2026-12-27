// DESKTOP-PANE-SPLIT (대표 12-03 «herdr 처럼 오른쪽 클릭 split 수평/수직 · 창 경계를 끌면 사이즈 조절 — els 와 데스크톱에») — the
// terminal page's in-tab split, pure. The model is els's own (src/els/pane-split.ts: the tree, the spans, the drag clamp,
// equalize, the fail-closed reader) and the menu is els's own list (src/els/pane-menu-items.ts) — imported, not copied.
// Here the unit is a CSS pixel instead of a terminal cell: the 1-unit divider is a 1 px line with a wider grab strip.
//
// One tab (its own terminal id = `main`) holds a tree of terminals: the tab's terminal plus `split-…` shells split off it.
// Split shells are never tabs (TerminalTabs skips the prefix when it merges the daemon's list) — the els reserved-workspace
// pattern. The tree is remembered per tab in localStorage; a tree that no longer reads back is «no split».

import { parse } from 'yaml';
import { parseLayoutModes, resolveLayoutModes } from '../../../../../src/els/layout-modes-core';
export { parseLayoutModes as parseDesktopLayoutModes, resolveLayoutModes as desktopLayoutMode };
import {
  canSplit,
  dividerAt,
  dragDivider,
  equalize,
  leavesOf,
  parseSplitTree,
  removeLeaf,
  splitGeometry as cellSplitGeometry,
  splitLeaf,
  type DividerRect,
  type SplitGeometry,
  type SplitTree,
} from '../../../../../src/els/pane-split';
import { paneMenuItems, type PaneMenuAction, type PaneMenuContext, type PaneMenuItem } from '../../../../../src/els/pane-menu-items';
import {
  NATIVE_PANE_MENU_FLAG,
  PANE_MENU_REQUEST,
  parsePaneMenuPick,
  type PaneMenuPick,
  type PaneMenuRequest,
} from '../../../../../src/els/pane-menu-bridge';

export type { SplitTree, SplitGeometry, DividerRect, PaneMenuAction, PaneMenuItem, PaneMenuPick };
export { leavesOf, paneMenuItems, parsePaneMenuPick };
/** Pixel panes meet at their boundary; the divider is an overlay, not an empty pixel. */
export const splitGeometry = (tree: SplitTree, w: number, h: number): SplitGeometry => cellSplitGeometry(tree, w, h, 0);

// ---- policy (graphs/policies/els-pane-split.yaml · desktop_pane_split + pane_split.double_click_ms) ----

export interface DesktopPaneSplitPolicy {
  readonly minWidthPx: number;
  readonly minHeightPx: number;
  readonly handlePx: number;
  readonly doubleClickMs: number;
}

const positiveInt = (value: unknown, field: string): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new Error(`els-pane-split policy: ${field} must be a positive integer`);
  return value;
};

/** The policy pack as the bundler hands it over: webpack gives the YAML text (asset/source), bun test the parsed object. */
export function parseDesktopPaneSplitPolicy(raw: unknown): DesktopPaneSplitPolicy {
  const doc = (typeof raw === 'string' ? parse(raw) : raw) as { version?: unknown; pane_split?: Record<string, unknown>; desktop_pane_split?: Record<string, unknown> } | null;
  if (!doc || typeof doc !== 'object' || doc.version !== 1) throw new Error('els-pane-split policy: version must be 1');
  const desktop = doc.desktop_pane_split ?? {};
  return {
    minWidthPx: positiveInt(desktop.min_width_px, 'desktop_pane_split.min_width_px'),
    minHeightPx: positiveInt(desktop.min_height_px, 'desktop_pane_split.min_height_px'),
    handlePx: positiveInt(desktop.handle_px, 'desktop_pane_split.handle_px'),
    doubleClickMs: positiveInt(doc.pane_split?.double_click_ms, 'pane_split.double_click_ms'),
  };
}

/** els's minimum (cells) read as pixels — the same clamp code runs on both. */
const minSize = (policy: DesktopPaneSplitPolicy) => ({ minCols: policy.minWidthPx, minRows: policy.minHeightPx });

// ---- split shells ----

export const SPLIT_TERMINAL_PREFIX = 'split-';
export const isSplitTerminalId = (id: string): boolean => id.startsWith(SPLIT_TERMINAL_PREFIX);
/** A fresh split shell id (the client names it so the daemon's list can tell it from a tab). */
export function newSplitTerminalId(now: number, random: number): string {
  return `${SPLIT_TERMINAL_PREFIX}${now.toString(36)}${Math.floor(random * 36 ** 4).toString(36).padStart(4, '0')}`;
}

// ---- persistence (per tab) ----

export const SPLIT_STORAGE_KEY = 'elanous.webterm.splitTrees.v1';
type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;

/** Every remembered tree, read back fail-closed: a tree whose first leaf is not its tab is dropped. */
export function loadSplitTrees(storage: Storage | null): Record<string, SplitTree> {
  if (!storage) return {};
  let raw: unknown;
  try { raw = JSON.parse(storage.getItem(SPLIT_STORAGE_KEY) ?? '{}'); } catch { return {}; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const trees: Record<string, SplitTree> = {};
  for (const [tab, value] of Object.entries(raw as Record<string, unknown>)) {
    const tree = parseSplitTree(value, tab);
    if (tree) trees[tab] = tree;
  }
  return trees;
}

/** Remember (or with undefined, forget) one tab's tree. Storage errors keep the on-screen split. */
export function saveSplitTree(storage: Storage | null, trees: Readonly<Record<string, SplitTree>>, tab: string, tree: SplitTree | undefined): Record<string, SplitTree> {
  const next = { ...trees };
  if (tree) next[tab] = tree; else delete next[tab];
  try { storage?.setItem(SPLIT_STORAGE_KEY, JSON.stringify(next)); } catch { /* keep the in-memory tree */ }
  return next;
}

// ---- the menu ----

/** What the right-click menu offers on `pane` of tab `main` inside a w × h px area. */
export function paneMenuContextFor(tree: SplitTree | undefined, main: string, pane: string, w: number, h: number, policy: DesktopPaneSplitPolicy, splitEnabled = true): PaneMenuContext {
  const rect = tree ? splitGeometry(tree, w, h).leaves.find((one) => one.pane === pane) : { w, h };
  const room = rect ?? { w: 0, h: 0 };
  return {
    canSplitRight: splitEnabled && canSplit(room, 'right', minSize(policy)),
    canSplitDown: splitEnabled && canSplit(room, 'down', minSize(policy)),
    // The tab's own terminal closes from the tab bar (with its confirm); here only a split shell closes.
    canClose: pane !== main && leavesOf(tree).includes(pane),
    canRename: false,
  };
}

export interface PaneActionOutcome {
  readonly tree: SplitTree | undefined;
  /** A new split shell to mount (its XtermView spawns it in the clicked pane's folder). */
  readonly spawn?: string;
  /** A split shell to destroy on the daemon. */
  readonly destroy?: string;
}

/** Apply a menu pick. Anything not allowed in `context` (stale menu, wrong pane) changes nothing. */
export function applyPaneMenuAction(tree: SplitTree | undefined, main: string, pane: string, action: PaneMenuAction, context: PaneMenuContext, newId: string): PaneActionOutcome {
  if (pane !== main && !leavesOf(tree).includes(pane)) return { tree };
  if (action === 'split-right' && context.canSplitRight) return { tree: splitLeaf(tree, main, pane, 'right', newId), spawn: newId };
  if (action === 'split-down' && context.canSplitDown) return { tree: splitLeaf(tree, main, pane, 'down', newId), spawn: newId };
  if (action === 'close' && context.canClose) return { tree: removeLeaf(tree, pane), destroy: pane };
  return { tree };
}

// ---- the divider drag ----

/** The divider a press at (x, y) px grabs — half the grab strip on each side of the 1 px line. */
export function dividerAtPx(geometry: SplitGeometry, x: number, y: number, policy: DesktopPaneSplitPolicy): DividerRect | undefined {
  return dividerAt(geometry, Math.round(x), Math.round(y), Math.floor(policy.handlePx / 2));
}

/** Move a divider to `pointer` px (along its axis); each side keeps its minimum size. */
export function dragDividerPx(tree: SplitTree, divider: DividerRect, pointer: number, policy: DesktopPaneSplitPolicy): SplitTree {
  return dragDivider(tree, divider, Math.round(pointer), minSize(policy));
}

/** Two presses on the same divider within the policy's window = equalize that split. */
export function isDoubleClick(last: { split: string; at: number } | null, split: string, now: number, policy: DesktopPaneSplitPolicy): boolean {
  return last !== null && last.split === split && now - last.at <= policy.doubleClickMs;
}
export { equalize };

// ---- the desktop app's native menu (src/els/pane-menu-bridge.ts) ----

type PaneMenuWindow = Record<string, unknown>;

/** The desktop app announced it draws the menu natively. A browser (or an older desktop build) has no flag. */
export function hasNativePaneMenu(win: PaneMenuWindow | undefined): boolean {
  return win?.[NATIVE_PANE_MENU_FLAG] === true;
}

/** Leave the request for the desktop main process (it reads and clears it on Electron's context-menu event). */
export function leavePaneMenuRequest(win: PaneMenuWindow, request: PaneMenuRequest): void {
  win[PANE_MENU_REQUEST] = request;
}
