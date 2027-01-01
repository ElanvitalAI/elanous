// DESKTOP-CELL-LAYOUT-POLICY (대표 12-06 12:5x · 내부 문서 `DESKTOP-SHELL-REDESIGN` §4e ①) — «everything is a cell».
// Chat, terminals, the browser and the files are cells of one layout: sidebar + one focus cell + a status strip of the
// other cells (⚠ needs-you cells on top) · ⌘⇧G grid · the browser takes the focus slot (dual focus on wide windows, the
// driving agent pinned beside it) · an empty or popped-out browser makes no cell · narrow windows fold cell by cell.
// Pure rules — no React, no window, no Node: the PWA and the sim scenes call them. Every number comes from
// graphs/policies/desktop-layout.yaml (parsed here; a malformed file throws, naming the field).
//
// Three faces — observation: `cellLayoutLogLine` is the one `[desktop] cells …` line the page logs per layout change ·
// grounds: every cell left out of the layout carries why (`absent[].why`), every folded cell is marked `mode: 'row'` ·
// repair: a stored layout that does not read back falls back field by field (never a blank centre).

import { isLauncherId } from './ssh-launchers.js';

// `app` = an app run from the Apps screen (DESKTOP-APPS-FIND-RUN · DESKTOP-SHELL-REDESIGN §5h) — one app, one cell.
export type CellKind = 'chat' | 'terminal' | 'browser' | 'files' | 'app' | 'canvas' | 'screen';
const KINDS: readonly CellKind[] = ['chat', 'terminal', 'browser', 'files', 'app', 'canvas', 'screen'];
export type CollapseRank = 'attention' | CellKind;

export interface DesktopCellLayoutPolicy {
  readonly cells: { readonly kinds: readonly CellKind[]; readonly defaultCells: readonly CellKind[]; readonly maxCells: number; readonly storageKey: string };
  readonly sidebar: { readonly widthPx: number; readonly hideBelowWindowPx: number };
  readonly focus: { readonly ratio: number; readonly minRatio: number; readonly maxRatio: number; readonly minPx: number };
  readonly strip: { readonly minPx: number; readonly maxPx: number; readonly miniHeightPx: number; readonly previewLines: number; readonly rowHeightPx: number };
  readonly dualFocus: { readonly minWindowPx: number; readonly centerRatio: number; readonly driverRatio: number; readonly minDriverRatio: number; readonly maxDriverRatio: number };
  readonly grid: { readonly columns: readonly { readonly minWindowPx: number; readonly columns: number }[]; readonly maxRows: number };
  readonly terminalSplit: { readonly minWidthPx: number; readonly minHeightPx: number };
  readonly collapsePriority: readonly CollapseRank[];
}

const fail = (field: string, why: string): never => {
  throw new Error(`desktop-layout policy: ${field} ${why}`);
};
const record = (value: unknown, field: string): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : fail(field, 'must be a mapping');
const positive = (value: unknown, field: string): number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : fail(field, 'must be a positive whole number');
const whole = (value: unknown, field: string): number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : fail(field, 'must be a whole number ≥ 0');
const share = (value: unknown, field: string): number =>
  typeof value === 'number' && value > 0 && value < 1 ? value : fail(field, 'must be between 0 and 1');
const kind = (value: unknown, field: string): CellKind =>
  KINDS.includes(value as CellKind) ? value as CellKind : fail(field, `must be one of ${KINDS.join(' · ')}`);

/** The policy as the bundler hands it over, already parsed (the PWA parses webpack's text first). */
export function parseDesktopCellLayout(raw: unknown): DesktopCellLayoutPolicy {
  const doc = record(raw, 'document');
  if (doc.version !== 1) fail('version', 'must be 1');
  const cells = record(doc.cells, 'cells');
  if (!Array.isArray(cells.kinds) || cells.kinds.length === 0) fail('cells.kinds', 'must be a non-empty list');
  const kinds = (cells.kinds as unknown[]).map((k, i) => kind(k, `cells.kinds[${i}]`));
  if (!Array.isArray(cells.default_cells) || cells.default_cells.length === 0) fail('cells.default_cells', 'must be a non-empty list');
  const defaultCells = (cells.default_cells as unknown[]).map((k, i) => kind(k, `cells.default_cells[${i}]`));
  const maxCells = positive(cells.max_cells, 'cells.max_cells');
  if (defaultCells.length > maxCells) fail('cells.default_cells', 'must not exceed cells.max_cells');
  if (typeof cells.storage_key !== 'string' || !cells.storage_key.trim()) fail('cells.storage_key', 'must be a name');
  const sidebar = record(doc.sidebar, 'sidebar');
  const focus = record(doc.focus, 'focus');
  const strip = record(doc.strip, 'strip');
  const dual = record(doc.dual_focus, 'dual_focus');
  const grid = record(doc.grid, 'grid');
  const terminalSplit = record(doc.terminal_split ?? {}, 'terminal_split');
  const out: DesktopCellLayoutPolicy = {
    cells: { kinds, defaultCells, maxCells, storageKey: (cells.storage_key as string).trim() },
    sidebar: { widthPx: positive(sidebar.width_px, 'sidebar.width_px'), hideBelowWindowPx: whole(sidebar.hide_below_window_px, 'sidebar.hide_below_window_px') },
    focus: {
      ratio: share(focus.ratio, 'focus.ratio'),
      minRatio: share(focus.min_ratio, 'focus.min_ratio'),
      maxRatio: share(focus.max_ratio, 'focus.max_ratio'),
      minPx: positive(focus.min_px, 'focus.min_px'),
    },
    strip: {
      minPx: positive(strip.min_px, 'strip.min_px'),
      maxPx: positive(strip.max_px, 'strip.max_px'),
      miniHeightPx: positive(strip.mini_height_px, 'strip.mini_height_px'),
      previewLines: positive(strip.preview_lines, 'strip.preview_lines'),
      rowHeightPx: positive(strip.row_height_px, 'strip.row_height_px'),
    },
    dualFocus: {
      minWindowPx: positive(dual.min_window_px, 'dual_focus.min_window_px'),
      centerRatio: share(dual.center_ratio, 'dual_focus.center_ratio'),
      driverRatio: share(dual.driver_ratio, 'dual_focus.driver_ratio'),
      minDriverRatio: share(dual.min_driver_ratio, 'dual_focus.min_driver_ratio'),
      maxDriverRatio: share(dual.max_driver_ratio, 'dual_focus.max_driver_ratio'),
    },
    grid: { columns: [], maxRows: positive(grid.max_rows, 'grid.max_rows') },
    terminalSplit: { minWidthPx: positive(terminalSplit.min_width_px ?? 240, 'terminal_split.min_width_px'), minHeightPx: positive(terminalSplit.min_height_px ?? 160, 'terminal_split.min_height_px') },
    collapsePriority: [],
  };
  if (!(out.focus.minRatio <= out.focus.ratio && out.focus.ratio <= out.focus.maxRatio)) fail('focus.ratio', 'must sit between focus.min_ratio and focus.max_ratio');
  if (out.strip.minPx > out.strip.maxPx) fail('strip.min_px', 'must not exceed strip.max_px');
  if (out.strip.rowHeightPx >= out.strip.miniHeightPx) fail('strip.row_height_px', 'must be less than strip.mini_height_px');
  const d = out.dualFocus;
  if (!(d.minDriverRatio <= d.driverRatio && d.driverRatio <= d.maxDriverRatio)) fail('dual_focus.driver_ratio', 'must sit between min_driver_ratio and max_driver_ratio');
  if (!Array.isArray(grid.columns) || grid.columns.length === 0) fail('grid.columns', 'must be a non-empty list');
  const columns = (grid.columns as unknown[]).map((row, i) => {
    const r = record(row, `grid.columns[${i}]`);
    return { minWindowPx: whole(r.min_window_px, `grid.columns[${i}].min_window_px`), columns: positive(r.columns, `grid.columns[${i}].columns`) };
  });
  for (let i = 1; i < columns.length; i++) if (columns[i]!.minWindowPx >= columns[i - 1]!.minWindowPx) fail('grid.columns', 'must go from the widest window down');
  if (columns.at(-1)!.minWindowPx !== 0) fail('grid.columns', 'must end with a min_window_px: 0 row (the catch-all)');
  if (!Array.isArray(doc.collapse_priority)) fail('collapse_priority', 'must be a list');
  const ranks = (doc.collapse_priority as unknown[]).map((r, i) => (r === 'attention' ? 'attention' : kind(r, `collapse_priority[${i}]`)) as CollapseRank);
  for (const want of ['attention', ...kinds] as CollapseRank[]) if (!ranks.includes(want)) fail('collapse_priority', `must name «${want}»`);
  if (new Set(ranks).size !== ranks.length) fail('collapse_priority', 'repeats a name');
  return { ...out, grid: { columns, maxRows: out.grid.maxRows }, collapsePriority: ranks };
}

// ── the state of one project's cells ────────────────────────────────────────────────────────────────────────────────

export interface CellSpec {
  readonly id: string;
  readonly kind: CellKind;
  /** ⚠ — the cell waits for the person (a trust prompt, a setup question, an approval). */
  readonly attention?: boolean;
  /** A browser with no page yet: no cell (§4e ④). */
  readonly empty?: boolean;
  /** The browser popped out into its own window (⇧⌘O): out of this window's layout. */
  readonly poppedOut?: boolean;
  /** Terminal cells: the daemon PTY (a `split-…` id) and what runs in it (null = the picker shows, no PTY yet). */
  readonly terminalId?: string;
  readonly launcher?: string | null;
  /** The service started this shell for a team: the tile joins it and never starts a program by itself. */
  readonly joined?: boolean;
  /** Split from this terminal cell, right or below it. */
  readonly split?: { readonly target: string; readonly direction: 'right' | 'down' };
  /** App cells: which app, its name, where it runs (an https address · checked when read back) and the devices allowed. */
  readonly app?: { readonly id: string; readonly name: string; readonly entry: string; readonly allow: readonly string[] };
  /** Screen cells: one screen of the menu tree (its id, label and `/route`). */
  readonly screen?: { readonly id: string; readonly label: string; readonly route: `/${string}` };
}

export type TerminalSplitDirection = 'right' | 'down';
export interface TerminalSplitLeaf { readonly kind: 'pane'; readonly id: string }
export interface TerminalSplitBranch {
  readonly kind: 'split';
  readonly direction: TerminalSplitDirection;
  /** Share of the first child. Every split remembers its own pane and direction. */
  readonly ratio: number;
  readonly a: TerminalSplitNode;
  readonly b: TerminalSplitNode;
}
export type TerminalSplitNode = TerminalSplitLeaf | TerminalSplitBranch;
export interface TerminalSplitState {
  readonly root: TerminalSplitNode;
  readonly focus: string | null;
}

export interface TerminalSplitRect extends CellRect { readonly id: string }
export interface TerminalSplitDivider { readonly path: string; readonly direction: TerminalSplitDirection; readonly x: number; readonly y: number; readonly w: number; readonly h: number; readonly start: number; readonly size: number }

export function terminalSplitLeaves(node: TerminalSplitNode): string[] {
  return node.kind === 'pane' ? [node.id] : [...terminalSplitLeaves(node.a), ...terminalSplitLeaves(node.b)];
}

const mapTerminalSplit = (node: TerminalSplitNode, visit: (leaf: TerminalSplitLeaf) => TerminalSplitNode): TerminalSplitNode => {
  if (node.kind === 'pane') return visit(node);
  const a = mapTerminalSplit(node.a, visit);
  const b = mapTerminalSplit(node.b, visit);
  return a === node.a && b === node.b ? node : { ...node, a, b };
};

/** Split the selected leaf and give the new shell half of that leaf's rectangle. */
export function splitTerminalTree(root: TerminalSplitNode, paneId: string, direction: TerminalSplitDirection, newPaneId: string): TerminalSplitNode {
  if (!terminalSplitLeaves(root).includes(paneId) || terminalSplitLeaves(root).includes(newPaneId)) return root;
  return mapTerminalSplit(root, (leaf) => leaf.id === paneId
    ? { kind: 'split', direction, ratio: 0.5, a: leaf, b: { kind: 'pane', id: newPaneId } }
    : leaf);
}

/** Remove a leaf; the sibling takes its parent's rectangle. A final leaf removes the split surface. */
export function removeTerminalTree(root: TerminalSplitNode | undefined, paneId: string): TerminalSplitNode | null {
  if (!root || !terminalSplitLeaves(root).includes(paneId)) return root ?? null;
  const remove = (node: TerminalSplitNode): TerminalSplitNode | null => {
    if (node.kind === 'pane') return node.id === paneId ? null : node;
    const a = remove(node.a);
    const b = remove(node.b);
    if (!a) return b;
    if (!b) return a;
    return a === node.a && b === node.b ? node : { ...node, a, b };
  };
  return remove(root);
}

const splitRatio = (value: number): number => Math.min(0.95, Math.max(0.05, Number.isFinite(value) ? value : 0.5));

export function setTerminalSplitRatio(root: TerminalSplitNode, path: string, ratio: number): TerminalSplitNode {
  if (root.kind === 'pane') return root;
  if (!path) return { ...root, ratio: splitRatio(ratio) };
  return path[0] === 'a'
    ? { ...root, a: setTerminalSplitRatio(root.a, path.slice(1), ratio) }
    : { ...root, b: setTerminalSplitRatio(root.b, path.slice(1), ratio) };
}

export function terminalSplitRects(root: TerminalSplitNode, width: number, height: number): TerminalSplitRect[] {
  const out: TerminalSplitRect[] = [];
  const walk = (node: TerminalSplitNode, x: number, y: number, w: number, h: number): void => {
    if (node.kind === 'pane') { out.push({ id: node.id, x, y, w, h }); return; }
    if (node.direction === 'right') {
      const first = Math.round(w * splitRatio(node.ratio));
      walk(node.a, x, y, first, h);
      walk(node.b, x + first, y, w - first, h);
    } else {
      const first = Math.round(h * splitRatio(node.ratio));
      walk(node.a, x, y, w, first);
      walk(node.b, x, y + first, w, h - first);
    }
  };
  walk(root, 0, 0, Math.max(0, Math.round(width)), Math.max(0, Math.round(height)));
  return out;
}

export function terminalSplitNeighbor(root: TerminalSplitNode, paneId: string, direction: 'left' | 'right' | 'up' | 'down'): string | null {
  const rects = terminalSplitRects(root, 10000, 10000);
  const from = rects.find((rect) => rect.id === paneId);
  if (!from) return null;
  const overlap = (a0: number, a1: number, b0: number, b1: number): number => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
  let best: { id: string; gap: number; shared: number } | null = null;
  for (const rect of rects) {
    if (rect.id === paneId) continue;
    let gap: number; let shared: number;
    if (direction === 'right') { gap = rect.x - (from.x + from.w); shared = overlap(from.y, from.y + from.h, rect.y, rect.y + rect.h); }
    else if (direction === 'left') { gap = from.x - (rect.x + rect.w); shared = overlap(from.y, from.y + from.h, rect.y, rect.y + rect.h); }
    else if (direction === 'down') { gap = rect.y - (from.y + from.h); shared = overlap(from.x, from.x + from.w, rect.x, rect.x + rect.w); }
    else { gap = from.y - (rect.y + rect.h); shared = overlap(from.x, from.x + from.w, rect.x, rect.x + rect.w); }
    if (gap < 0 || shared <= 0) continue;
    if (!best || gap < best.gap || (gap === best.gap && shared > best.shared)) best = { id: rect.id, gap, shared };
  }
  return best?.id ?? null;
}

export function canSplitTerminalPane(root: TerminalSplitNode, paneId: string, direction: TerminalSplitDirection, width: number, height: number, minimum: { readonly minWidthPx: number; readonly minHeightPx: number }): boolean {
  const rect = terminalSplitRects(root, width, height).find((item) => item.id === paneId);
  return !!rect && (direction === 'right' ? rect.w >= minimum.minWidthPx * 2 : rect.h >= minimum.minHeightPx * 2);
}

export function terminalSplitDividers(root: TerminalSplitNode, width: number, height: number): TerminalSplitDivider[] {
  const out: TerminalSplitDivider[] = [];
  const walk = (node: TerminalSplitNode, path: string, x: number, y: number, w: number, h: number): void => {
    if (node.kind === 'pane') return;
    if (node.direction === 'right') {
      const first = Math.round(w * splitRatio(node.ratio));
      out.push({ path, direction: 'right', x: x + first, y, w: 1, h, start: x, size: w });
      walk(node.a, `${path}a`, x, y, first, h);
      walk(node.b, `${path}b`, x + first, y, w - first, h);
    } else {
      const first = Math.round(h * splitRatio(node.ratio));
      out.push({ path, direction: 'down', x, y: y + first, w, h: 1, start: y, size: h });
      walk(node.a, `${path}a`, x, y, w, first);
      walk(node.b, `${path}b`, x, y + first, w, h - first);
    }
  };
  walk(root, '', 0, 0, Math.max(0, Math.round(width)), Math.max(0, Math.round(height)));
  return out;
}

export interface CellState {
  readonly cells: readonly CellSpec[];
  readonly focus: string | null;
  /** Dual focus: the cell on the browser's left (the one that asked for it, or the agent driving it). */
  readonly companion: string | null;
  /** Cells that lost the focus most recently, newest first: they head the strip (after the ⚠ cells). */
  readonly stripTop: readonly string[];
  readonly view: 'focus' | 'grid';
  /** Only split-made terminal panes share this tree; ordinary new terminals remain in the strip. */
  readonly terminalSplit?: TerminalSplitState;
  /** Terminal-mode split orientation. The terminal cells themselves own the full center area. */
  readonly terminalSplitDirection?: 'right' | 'down';
  /** Dragged shares (remembered per project); null = the policy's. */
  readonly sizes: { readonly focusRatio: number | null; readonly driverRatio: number | null };
  /** An agent drives the browser: who, which browser, and the focus to go back to when it stops. */
  readonly driving: { readonly agent: string; readonly browser: string; readonly before: { readonly focus: string | null; readonly companion: string | null } } | null;
}

export function defaultCellState(policy: DesktopCellLayoutPolicy, mintId: (kind: CellKind) => string): CellState {
  const cells = policy.cells.defaultCells.map((k) => ({ id: mintId(k), kind: k }));
  return { cells, focus: cells[0]?.id ?? null, companion: null, stripTop: [], view: 'focus', sizes: { focusRatio: null, driverRatio: null }, driving: null };
}

const present = (cell: CellSpec): boolean => !(cell.kind === 'browser' && (cell.empty || cell.poppedOut));
const has = (state: CellState, id: string | null): id is string => !!id && state.cells.some((c) => c.id === id && present(c));
const pushTop = (top: readonly string[], id: string | null, except: readonly (string | null)[]): string[] =>
  id && !except.includes(id) ? [id, ...top.filter((x) => x !== id)] : [...top];
const isWide = (cell: CellSpec | undefined): boolean => cell?.kind === 'browser' || cell?.kind === 'files';

/**
 * Focus a cell. The browser (or files) pairs with the cell that had the focus — the dual-focus left.
 * While an agent drives the browser, the pin holds: the browser keeps the focus with the agent beside it. Picking another
 * cell during the drive is kept as where the focus goes when the drive ends (`endDriving`), not applied now.
 */
export function focusCell(state: CellState, id: string): CellState {
  if (!has(state, id) || state.focus === id) return state;
  if (state.driving && has(state, state.driving.browser)) {
    if (id === state.driving.browser || id === state.driving.agent) return state;
    return { ...state, driving: { ...state.driving, before: { focus: id, companion: null } } };
  }
  const target = state.cells.find((c) => c.id === id);
  const prev = state.cells.find((c) => c.id === state.focus);
  const companion = state.driving && id === state.driving.browser && has(state, state.driving.agent)
    ? state.driving.agent
    : isWide(target) ? (prev && !isWide(prev) ? prev.id : state.companion) : null;
  return { ...state, focus: id, companion: has(state, companion) && companion !== id ? companion : null, stripTop: pushTop(state.stripTop, state.focus, [id, companion]).filter((x) => x !== id) };
}

/** Add a cell (at the limit nothing changes). It takes the focus; a browser with no page yet waits outside the layout. */
export function openCell(state: CellState, cell: CellSpec, policy: DesktopCellLayoutPolicy): CellState {
  if (state.cells.some((c) => c.id === cell.id)) return present(cell) ? focusCell(state, cell.id) : state;
  if (state.cells.length >= policy.cells.maxCells) return state;
  const next = { ...state, cells: [...state.cells, cell] };
  return present(cell) ? focusCell(next, cell.id) : next;
}

/** Update a cell in place (attention, a page loaded, popped out / docked back) and keep the focus valid. */
export function updateCell(state: CellState, id: string, patch: Partial<Omit<CellSpec, 'id' | 'kind'>>): CellState {
  const before = state.cells.find((c) => c.id === id);
  if (!before) return state;
  const after = { ...before, ...patch };
  let next: CellState = { ...state, cells: state.cells.map((c) => (c.id === id ? after : c)) };
  if (!present(before) && present(after) && after.kind === 'browser' && patch.empty === false) next = focusCell(next, id); // the first page: the browser takes the focus
  return settle(next);
}

/** Close a cell; the strip's head (or the first cell) takes the focus. */
export function closeCell(state: CellState, id: string): CellState {
  if (!state.cells.some((c) => c.id === id)) return state;
  const driving = state.driving && (state.driving.agent === id || state.driving.browser === id) ? null : state.driving;
  return settle({ ...state, cells: state.cells.filter((c) => c.id !== id), stripTop: state.stripTop.filter((x) => x !== id), driving });
}

/** Keep focus / companion / stripTop pointing at cells that are in the layout. */
function settle(state: CellState): CellState {
  let focus = has(state, state.focus) ? state.focus : null;
  let companion = has(state, state.companion) ? state.companion : null;
  if (!focus) focus = companion ?? state.stripTop.find((x) => has(state, x)) ?? state.cells.find(present)?.id ?? null;
  if (companion === focus || !isWide(state.cells.find((c) => c.id === focus))) companion = null;
  const stripTop = state.stripTop.filter((x) => has(state, x) && x !== focus && x !== companion);
  return { ...state, focus, companion, stripTop };
}

/** An agent starts driving a browser cell: the browser takes the focus, the agent pins beside it (remembering what was). */
export function startDriving(state: CellState, agentId: string, browserId: string): CellState {
  if (!has(state, agentId) || !state.cells.some((c) => c.id === browserId && c.kind === 'browser')) return state;
  const before = state.driving?.before ?? { focus: state.focus, companion: state.companion };
  const withPage = state.cells.map((c) => (c.id === browserId ? { ...c, empty: false } : c));
  const s: CellState = { ...state, cells: withPage };
  const browserIn = has(s, browserId);
  return settle({
    ...s,
    focus: browserIn ? browserId : agentId,
    companion: browserIn ? agentId : null,
    stripTop: pushTop(s.stripTop, state.focus, [browserId, agentId]),
    driving: { agent: agentId, browser: browserId, before },
  });
}

/** The agent stops driving: the focus goes back to what it was (when those cells are still there). */
export function endDriving(state: CellState): CellState {
  if (!state.driving) return state;
  const { before } = state.driving;
  const focus = has(state, before.focus) ? before.focus : state.focus;
  return settle({ ...state, focus, companion: before.companion, stripTop: pushTop(state.stripTop, state.focus, [focus]), driving: null });
}

export function toggleGrid(state: CellState): CellState {
  return { ...state, view: state.view === 'grid' ? 'focus' : 'grid' };
}

/** A dragged divider: the focus | strip share, or the dual-focus left share — clamped to the policy's bounds. */
export function setCellSizes(state: CellState, policy: DesktopCellLayoutPolicy, sizes: { focusRatio?: number; driverRatio?: number }): CellState {
  const clamp = (v: number | undefined, lo: number, hi: number, keep: number | null): number | null =>
    v === undefined ? keep : Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : keep;
  return {
    ...state,
    sizes: {
      focusRatio: clamp(sizes.focusRatio, policy.focus.minRatio, policy.focus.maxRatio, state.sizes.focusRatio),
      driverRatio: clamp(sizes.driverRatio, policy.dualFocus.minDriverRatio, policy.dualFocus.maxDriverRatio, state.sizes.driverRatio),
    },
  };
}

/**
 * Terminals opened with «+» stand beside the others at full height, like the ones made by a split, instead of as a small
 * preview with empty space under it whose click swapped it with the large one (CEO 12-27). A terminal goes into the largest pane that can give it half; one that
 * finds no room stays in the strip. The panes that already stand keep their places and shares. Same state = nothing to do.
 */
export function terminalsBeside(state: CellState, policy: DesktopCellLayoutPolicy, width: number, height: number): CellState {
  if (state.view === 'grid' || state.driving || (!state.terminalSplit && state.terminalSplitDirection)) return state;
  const terminals = state.cells.filter((cell) => cell.kind === 'terminal' && !cell.poppedOut);
  if (terminals.length < 2 || terminals.some((cell) => cell.split)) return state;
  const before = state.terminalSplit?.root;
  // A pane whose terminal is gone gives its place back.
  let kept: TerminalSplitNode | null = before ?? null;
  for (const id of before ? terminalSplitLeaves(before) : []) if (kept && !terminals.some((cell) => cell.id === id)) kept = removeTerminalTree(kept, id);
  let root: TerminalSplitNode = kept ?? { kind: 'pane', id: terminals[0]!.id };
  for (const cell of terminals) {
    if (terminalSplitLeaves(root).includes(cell.id)) continue;
    const tree = root;
    const room = terminalSplitRects(tree, width, height).sort((a, b) => b.w * b.h - a.w * a.h)
      .flatMap((rect) => (rect.w >= rect.h ? ['right', 'down'] as const : ['down', 'right'] as const).map((direction) => ({ id: rect.id, direction })))
      .find((at) => canSplitTerminalPane(tree, at.id, at.direction, width, height, policy.terminalSplit));
    if (!room) break;
    root = splitTerminalTree(root, room.id, room.direction, cell.id);
  }
  const panes = terminalSplitLeaves(root);
  if (root === before || (!before && panes.length < 2)) return state;
  if (panes.length < 2) return { ...state, terminalSplit: undefined };
  const focus = state.terminalSplit?.focus ?? state.focus;
  return { ...state, terminalSplit: { root, focus: focus && panes.includes(focus) ? focus : panes[0]! } };
}

// ── the layout of one window size ───────────────────────────────────────────────────────────────────────────────────

export interface CellRect { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
export type SlotRole = 'focus' | 'dual-left' | 'dual-right' | 'grid';
export interface PlacedCell extends CellRect { readonly id: string; readonly kind: CellKind; readonly role: SlotRole; readonly attention: boolean }
export interface StripItem {
  readonly id: string; readonly kind: CellKind; readonly attention: boolean; readonly pinned: boolean; readonly mode: 'mini' | 'row';
  /** Lines of the cell's latest output a mini shows (policy strip.preview_lines); 0 for a one-line row. */
  readonly previewLines: number;
}
export interface CellLayout {
  readonly view: 'focus' | 'grid';
  readonly sidebar: CellRect | null;
  readonly slots: readonly PlacedCell[];
  /** column = a column of mini cells right of the centre · tabs = one line of tabs above the focus cell · none. */
  readonly stripAs: 'column' | 'tabs' | 'none';
  readonly strip: (CellRect & { readonly items: readonly StripItem[] }) | null;
  readonly absent: readonly { readonly id: string; readonly why: 'empty-browser' | 'popped-out' }[];
  readonly columns: number;
  readonly terminalDividers: readonly TerminalSplitDivider[];
}

const round = (n: number): number => Math.round(n);

/** Columns of the grid view for this window width (1 = no grid: focus + strip). */
export function gridColumnsFor(policy: DesktopCellLayoutPolicy, width: number): number {
  return (policy.grid.columns.find((row) => width >= row.minWindowPx) ?? policy.grid.columns.at(-1)!).columns;
}

function rankOf(policy: DesktopCellLayoutPolicy, cell: CellSpec): number {
  return policy.collapsePriority.indexOf(cell.attention ? 'attention' : cell.kind);
}

/**
 * Where every cell goes in a window of `width` × `height` px (the app's own viewport). Pure: same input, same answer.
 * Strip order = ⚠ cells · the pinned driver · the cells that lost the focus last · the rest in opening order. When the
 * strip cannot show every cell as a mini preview, the lowest `collapse_priority` fold to one line (their place stays).
 */
export interface CellLayoutOptions {
  /** The window's width when `width` is only the page's centre (thresholds — dual focus, grid columns — read the window). */
  readonly windowWidth?: number;
  /** false = the host draws its own sidebar outside `width` (the PWA's chat list): no sidebar rect, the content is `width`. */
  readonly sidebar?: boolean;
}

export function cellLayout(policy: DesktopCellLayoutPolicy, state: CellState, width: number, height: number, options: CellLayoutOptions = {}): CellLayout {
  const windowWidth = options.windowWidth ?? width;
  const absent = state.cells.filter((c) => !present(c)).map((c) => ({ id: c.id, why: c.poppedOut ? 'popped-out' as const : 'empty-browser' as const }));
  const s = settle(state);
  const live = s.cells.filter(present);
  const sidebarW = options.sidebar !== false && width >= policy.sidebar.hideBelowWindowPx ? policy.sidebar.widthPx : 0;
  const sidebar = sidebarW ? { x: 0, y: 0, w: sidebarW, h: height } : null;
  const x0 = sidebarW;
  const content = Math.max(0, width - sidebarW);
  const columnsAvail = gridColumnsFor(policy, windowWidth);
  const base = { sidebar, absent, columns: columnsAvail, terminalDividers: [] as readonly TerminalSplitDivider[] };
  if (live.length === 0) return { ...base, view: 'focus', slots: [], stripAs: 'none', strip: null };
  const byId = new Map(live.map((c) => [c.id, c]));
  const focus = byId.get(s.focus!) ?? live[0]!;
  const pinned = s.driving && byId.has(s.driving.agent) ? s.driving.agent : null;

  // The strip's lead after the ⚠ cells: the driving agent, else (focus view) the browser's companion when it is not beside it.
  let lead: string | null = pinned;
  const orderOthers = (cells: CellSpec[]): CellSpec[] => {
    const top = s.stripTop.filter((id) => cells.some((c) => c.id === id));
    const score = (c: CellSpec): number => (c.attention ? 0 : c.id === lead ? 1 : top.includes(c.id) ? 2 : 3);
    return cells
      .map((c, i) => ({ c, i, t: top.indexOf(c.id) }))
      .sort((a, b) => score(a.c) - score(b.c) || (score(a.c) === 2 ? a.t - b.t : a.i - b.i))
      .map((x) => x.c);
  };
  const stripItems = (cells: CellSpec[], stripH: number, forceRows: boolean): StripItem[] => {
    const n = cells.length;
    const { miniHeightPx: mini, rowHeightPx: row } = policy.strip;
    const minis = forceRows ? 0 : Math.max(0, Math.min(n, Math.floor((stripH - n * row) / (mini - row))));
    const keep = new Set(cells.map((c, i) => ({ c, i })).sort((a, b) => rankOf(policy, a.c) - rankOf(policy, b.c) || a.i - b.i).slice(0, minis).map((x) => x.c.id));
    return cells.map((c) => ({ id: c.id, kind: c.kind, attention: !!c.attention, pinned: c.id === pinned, mode: keep.has(c.id) ? 'mini' : 'row', previewLines: keep.has(c.id) ? policy.strip.previewLines : 0 }));
  };
  // A window smaller than the tab bar (or the strip) still answers sizes ≥ 0 — the cell is there, just 0 px tall.
  const place = (c: CellSpec, role: SlotRole, r: CellRect): PlacedCell => ({ id: c.id, kind: c.kind, role, attention: !!c.attention, x: round(r.x), y: round(r.y), w: Math.max(0, round(r.w)), h: Math.max(0, round(r.h)) });
  // Split-made terminal panes use their own tree. Ordinary terminals opened from the button/list remain in the strip.
  const split = s.terminalSplit;
  const splitIds = split ? terminalSplitLeaves(split.root).filter((id) => byId.has(id)) : [];
  // A cell outside the split that has the focus is drawn large as before; a click on a split pane brings the split back.
  if (split && splitIds.length >= 2 && s.view !== 'grid' && splitIds.includes(focus.id)) {
    const splitCells = splitIds.map((id) => byId.get(id)!).filter(Boolean);
    const others = orderOthers(live.filter((cell) => !splitIds.includes(cell.id)));
    const stripW = others.length ? Math.min(policy.strip.maxPx, Math.max(policy.strip.minPx, round(content * 0.18))) : 0;
    const paneW = Math.max(0, content - stripW);
    const slots = terminalSplitRects(split.root, paneW, height)
      .filter((rect) => splitCells.some((cell) => cell.id === rect.id))
      .map((rect) => place(byId.get(rect.id)!, 'focus', { x: x0 + rect.x, y: rect.y, w: rect.w, h: rect.h }));
    const strip = others.length ? { x: x0 + paneW, y: 0, w: stripW, h: height, items: stripItems(others, height, true) } : null;
    return {
      ...base,
      view: 'focus',
      slots,
      stripAs: strip ? 'column' : 'none',
      strip,
      terminalDividers: terminalSplitDividers(split.root, paneW, height).map((divider) => ({ ...divider, x: divider.x + x0, ...(divider.direction === 'right' ? { start: divider.start + x0 } : {}) })),
    };
  }

  // Older flat terminal state: retain its direction while it is migrated or when no split tree exists.
  if (!split && state.terminalSplitDirection && live.length > 1 && live.every((cell) => cell.kind === 'terminal')) {
    const down = state.terminalSplitDirection === 'down';
    const count = live.length;
    const ratio = count === 2 ? (state.sizes.focusRatio ?? 0.5) : 1 / count;
    const slots = live.map((cell, index) => {
      const first = index === 0;
      return place(cell, 'focus', down
        ? { x: x0, y: first ? 0 : height * ratio, w: content, h: first ? height * ratio : height * (1 - ratio) }
        : { x: first ? x0 : x0 + content * ratio, y: 0, w: first ? content * ratio : content * (1 - ratio), h: height });
    });
    return { ...base, view: 'focus', slots, stripAs: 'none', strip: null };
  }

  // ⌘⇧G — the grid: focus first, then by collapse priority; what does not fit waits in the strip as one line each.
  // The grid's columns also have to fit the centre itself: a column is never narrower than a strip column (strip.min_px),
  // and a grid that overflows keeps one strip column beside it. Too narrow for two columns → the focus view.
  const fitColumns = (count: number): number => {
    let cols = columnsAvail;
    while (cols > 1) {
      const over = count > cols * policy.grid.maxRows;
      if (content - (over ? policy.strip.minPx : 0) >= cols * policy.strip.minPx) break;
      cols -= 1;
    }
    return cols;
  };
  const gridColumns = fitColumns(live.length);
  // A drive pins its agent beside the browser: the grid steps aside until it ends.
  if (s.view === 'grid' && !s.driving && gridColumns > 1 && live.length > 1) {
    const capacity = gridColumns * policy.grid.maxRows;
    const ordered = [focus, ...live.filter((c) => c !== focus).map((c, i) => ({ c, i })).sort((a, b) => rankOf(policy, a.c) - rankOf(policy, b.c) || a.i - b.i).map((x) => x.c)];
    const inGrid = ordered.slice(0, capacity);
    const over = orderOthers(ordered.slice(capacity));
    const stripW = over.length ? policy.strip.minPx : 0;
    const gridW = content - stripW;
    // As square as it gets within the window's columns: 4 → 2 × 2 · 6 → 3 × 2 (2560) · 6 at 1440 → 2 × 2 + 2 in the strip.
    const cols = Math.min(gridColumns, Math.max(Math.ceil(inGrid.length / policy.grid.maxRows), Math.ceil(Math.sqrt(inGrid.length))));
    const rows = Math.ceil(inGrid.length / cols);
    const slots = inGrid.map((c, i) => {
      const row = Math.floor(i / cols);
      const col = i % cols;
      const rowCols = Math.min(cols, inGrid.length - row * cols);
      const left = round(col * gridW / rowCols);
      const right = round((col + 1) * gridW / rowCols);
      const top = round(row * height / rows);
      const bottom = round((row + 1) * height / rows);
      return place(c, 'grid', { x: x0 + left, y: top, w: right - left, h: bottom - top });
    });
    const strip = over.length ? { x: x0 + gridW, y: 0, w: stripW, h: height, items: stripItems(over, height, true) } : null;
    return { ...base, view: 'grid', slots, stripAs: strip ? 'column' : 'none', strip };
  }

  // Focus view (and dual focus when the browser has the focus beside its companion on a wide window).
  const companion = s.companion && byId.has(s.companion) ? byId.get(s.companion)! : null;
  const dual = !!companion && isWide(focus) && windowWidth >= policy.dualFocus.minWindowPx;
  // Narrow: the companion is not beside the browser — it heads the strip (pinned when it drives, else as the last focus).
  if (!dual && companion) lead = pinned ?? companion.id;
  const others = orderOthers(live.filter((c) => c !== focus && !(dual && c === companion)));
  const centerRatio = dual ? policy.dualFocus.centerRatio : s.sizes.focusRatio ?? policy.focus.ratio;
  let stripAs: CellLayout['stripAs'] = others.length ? 'column' : 'none';
  let stripW = others.length ? Math.min(policy.strip.maxPx, Math.max(policy.strip.minPx, round(content * (1 - centerRatio)))) : 0;
  if (others.length && content - stripW < policy.focus.minPx) { stripAs = 'tabs'; stripW = 0; }
  const top = stripAs === 'tabs' ? Math.min(Math.max(0, height), policy.strip.rowHeightPx) : 0;
  const centerW = content - stripW;
  const slots: PlacedCell[] = [];
  if (dual) {
    const leftW = centerW * (s.sizes.driverRatio ?? policy.dualFocus.driverRatio);
    slots.push(place(companion!, 'dual-left', { x: x0, y: top, w: leftW, h: height - top }));
    slots.push(place(focus, 'dual-right', { x: x0 + leftW, y: top, w: centerW - leftW, h: height - top }));
  } else {
    slots.push(place(focus, 'focus', { x: x0, y: top, w: centerW, h: height - top }));
  }
  const strip = stripAs === 'column'
    ? { x: x0 + centerW, y: 0, w: stripW, h: height, items: stripItems(others, height, false) }
    : stripAs === 'tabs'
      ? { x: x0, y: 0, w: content, h: top, items: stripItems(others, 0, true) }
      : null;
  return { ...base, view: 'focus', slots, stripAs, strip };
}

/** Where each strip item sits (absolute px, same space as the layout): minis stacked, rows one line, tabs side by side. */
export function stripItemRects(policy: DesktopCellLayoutPolicy, layout: CellLayout): Array<StripItem & CellRect> {
  const strip = layout.strip;
  if (!strip) return [];
  if (layout.stripAs === 'tabs') {
    const w = strip.w / Math.max(1, strip.items.length);
    return strip.items.map((item, i) => ({ ...item, x: round(strip.x + i * w), y: strip.y, w: round(w), h: strip.h }));
  }
  // Folded rows that do not all fit share what is left (every cell stays reachable — a click or ⌥⌘arrows).
  const minis = strip.items.filter((i) => i.mode === 'mini').length;
  const rows = strip.items.length - minis;
  const rowH = rows ? Math.min(policy.strip.rowHeightPx, Math.max(0, (strip.h - minis * policy.strip.miniHeightPx) / rows)) : 0;
  let y = strip.y;
  return strip.items.map((item) => {
    const h = item.mode === 'mini' ? policy.strip.miniHeightPx : rowH;
    const rect = { ...item, x: strip.x, y, w: strip.w, h };
    y += h;
    return rect;
  });
}

/** Reading order (slots, then the strip) — ⌥⌘← / ⌥⌘→ step through it. */
export function cellOrder(layout: CellLayout): string[] {
  return [...layout.slots.map((s) => s.id), ...(layout.strip?.items.map((i) => i.id) ?? [])];
}

/** The one observation line per layout change: `[desktop] cells view=… focus=… strip=… absent=…`. */
export function cellLayoutLogLine(layout: CellLayout): string {
  const slots = layout.slots.map((s) => `${s.role}:${s.kind}`).join(',') || 'none';
  const strip = layout.strip ? `${layout.stripAs}:${layout.strip.items.length}(mini ${layout.strip.items.filter((i) => i.mode === 'mini').length}, ⚠ ${layout.strip.items.filter((i) => i.attention).length})` : 'none';
  const absent = layout.absent.map((a) => a.why).join(',') || 'none';
  return `[desktop] cells view=${layout.view} slots=${slots} strip=${strip} absent=${absent}`;
}

// ── memory (one key per project, restored after a restart) ──────────────────────────────────────────────────────────

const ID_RE = /^[\w.:-]{1,128}$/;

export function cellStateStorageKey(policy: DesktopCellLayoutPolicy, projectId: string | null): string {
  return `${policy.cells.storageKey}.${projectId && projectId.trim() ? projectId.trim() : 'none'}`;
}

const writeTerminalSplit = (node: TerminalSplitNode): unknown => node.kind === 'pane'
  ? { kind: 'pane', id: node.id }
  : { kind: 'split', direction: node.direction, ratio: node.ratio, a: writeTerminalSplit(node.a), b: writeTerminalSplit(node.b) };

const readTerminalSplit = (raw: unknown, seen = new Set<string>(), depth = 0): TerminalSplitNode | null => {
  if (!raw || typeof raw !== 'object' || depth > 16) return null;
  const r = raw as Record<string, unknown>;
  if (r.kind === 'pane') {
    if (typeof r.id !== 'string' || !ID_RE.test(r.id) || seen.has(r.id)) return null;
    seen.add(r.id);
    return { kind: 'pane', id: r.id };
  }
  if (r.kind !== 'split' || (r.direction !== 'right' && r.direction !== 'down')) return null;
  const a = readTerminalSplit(r.a, seen, depth + 1);
  const b = readTerminalSplit(r.b, seen, depth + 1);
  if (!a || !b) return null;
  const ratio = typeof r.ratio === 'number' && r.ratio > 0 && r.ratio < 1 ? r.ratio : 0.5;
  return { kind: 'split', direction: r.direction, ratio, a, b };
};

/** What is remembered: the cells (attention is live state — not kept), the focus, the dragged sizes, the view. */
export function writeCellState(state: CellState): string {
  return JSON.stringify({
    cells: state.cells.map((c) => ({
      id: c.id, kind: c.kind, ...(c.empty ? { empty: true } : {}), ...(c.poppedOut ? { poppedOut: true } : {}),
      ...(c.terminalId ? { terminalId: c.terminalId, launcher: c.launcher ?? null, ...(c.joined ? { joined: true } : {}), ...(c.split ? { split: c.split } : {}) } : {}),
      ...(c.kind === 'app' && c.app ? { app: c.app } : {}),
      ...(c.kind === 'screen' && c.screen ? { screen: c.screen } : {}),
    })),
    focus: state.focus, companion: state.companion, stripTop: state.stripTop, view: state.view, ...(state.terminalSplitDirection ? { terminalSplitDirection: state.terminalSplitDirection } : {}), ...(state.terminalSplit ? { terminalSplit: { root: writeTerminalSplit(state.terminalSplit.root), focus: state.terminalSplit.focus } } : {}), sizes: state.sizes,
  });
}

/** A stored layout read back; whatever does not read falls back (a broken cell is dropped, an empty list = the default). */
export function readCellState(text: string | null, policy: DesktopCellLayoutPolicy, mintId: (kind: CellKind) => string): CellState {
  const fallback = defaultCellState(policy, mintId);
  if (!text) return fallback;
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return fallback; }
  if (!raw || typeof raw !== 'object') return fallback;
  const r = raw as Record<string, unknown>;
  const seen = new Set<string>();
  const cells: CellSpec[] = [];
  for (const item of Array.isArray(r.cells) ? r.cells : []) {
    if (!item || typeof item !== 'object') continue;
    const c = item as Record<string, unknown>;
    if (typeof c.id !== 'string' || !ID_RE.test(c.id) || seen.has(c.id) || !policy.cells.kinds.includes(c.kind as CellKind)) continue;
    if (cells.length >= policy.cells.maxCells) break;
    seen.add(c.id);
    const terminal = c.kind === 'terminal' && typeof c.terminalId === 'string' && ID_RE.test(c.terminalId)
      ? { terminalId: c.terminalId, launcher: isLauncherId(c.launcher) ? c.launcher : null, ...(c.joined === true ? { joined: true } : {}) }
      : {};
    const app = c.kind === 'app' ? readAppCell(c.app) : undefined;
    if (c.kind === 'app' && !app) continue; // an app cell that does not say what to run is dropped
    const screen = c.kind === 'screen' ? readScreenCell(c.screen) : undefined;
    if (c.kind === 'screen' && !screen) continue;
    const splitValue = c.split && typeof c.split === 'object' ? c.split as Record<string, unknown> : null;
    const split = c.kind === 'terminal' && splitValue && typeof splitValue.target === 'string' && ID_RE.test(splitValue.target) && splitValue.target !== c.id && (splitValue.direction === 'right' || splitValue.direction === 'down')
      ? { split: { target: splitValue.target, direction: splitValue.direction } } as const : {};
    // A terminal without a PTY id is kept (a picker not answered yet); the host mints its id before it starts one.
    cells.push({ id: c.id, kind: c.kind as CellKind, ...(c.empty === true ? { empty: true } : {}), ...(c.poppedOut === true ? { poppedOut: true } : {}), ...terminal, ...split, ...(app ? { app } : {}), ...(screen ? { screen } : {}) });
  }
  if (cells.length === 0) return fallback;
  // Only an empty or popped-out browser left: the centre would be blank — the default cells come back in front of it.
  if (!cells.some(present)) {
    for (const extra of fallback.cells.slice(0, Math.max(0, policy.cells.maxCells - cells.length)).reverse()) if (!seen.has(extra.id)) { cells.unshift(extra); seen.add(extra.id); }
    if (!cells.some(present)) return fallback;
  }
  const id = (v: unknown): string | null => (typeof v === 'string' && seen.has(v) ? v : null);
  const ratio = (v: unknown, lo: number, hi: number): number | null => (typeof v === 'number' && v >= lo && v <= hi ? v : null);
  const sizes = (r.sizes && typeof r.sizes === 'object' ? r.sizes : {}) as Record<string, unknown>;
  const rawSplit = r.terminalSplit && typeof r.terminalSplit === 'object' ? r.terminalSplit as Record<string, unknown> : null;
  const splitRoot = rawSplit ? readTerminalSplit(rawSplit.root) : null;
  const splitIds = splitRoot ? terminalSplitLeaves(splitRoot) : [];
  const oldDirection = r.terminalSplitDirection === 'down' || r.terminalSplitDirection === 'right' ? r.terminalSplitDirection : undefined;
  const terminalIds = cells.filter((cell) => cell.kind === 'terminal').map((cell) => cell.id);
  const oldRoot = oldDirection && !splitRoot && terminalIds.length > 1
    ? terminalIds.slice(1).reduce<TerminalSplitNode>((node, pane) => ({ kind: 'split', direction: oldDirection, ratio: 1 / (terminalIds.indexOf(pane) + 1), a: node, b: { kind: 'pane', id: pane } }), { kind: 'pane', id: terminalIds[0]! })
    : null;
  const acceptedRoot = splitRoot ?? oldRoot;
  const acceptedIds = acceptedRoot ? terminalSplitLeaves(acceptedRoot) : [];
  const terminalSplit = acceptedRoot && acceptedIds.length >= 2 && acceptedIds.every((pane) => cells.some((cell) => cell.id === pane && cell.kind === 'terminal'))
    ? { root: acceptedRoot, focus: id(rawSplit?.focus) ?? acceptedIds[0]! } : undefined;
  return settle({
    cells,
    focus: id(r.focus),
    companion: id(r.companion),
    stripTop: Array.isArray(r.stripTop) ? r.stripTop.map(id).filter((x): x is string => !!x) : [],
    view: r.view === 'grid' ? 'grid' : 'focus',
    ...(oldDirection ? { terminalSplitDirection: oldDirection } : {}),
    ...(terminalSplit ? { terminalSplit } : {}),
    sizes: {
      focusRatio: ratio(sizes.focusRatio, policy.focus.minRatio, policy.focus.maxRatio),
      driverRatio: ratio(sizes.driverRatio, policy.dualFocus.minDriverRatio, policy.dualFocus.maxDriverRatio),
    },
    driving: null,
  });
}

// ── DESKTOP-BROWSER-AS-CELL (§4e ④): the desktop app's native browser / files views as cells ───────────────────────────

export const BROWSER_CELL_ID = 'browser-main';
export const FILES_CELL_ID = 'files-main';

/** What the desktop main reports about its native views (apps/desktop/src/cell-host.ts `elanous:cells-native`). */
export interface NativeCellsState {
  readonly browser: {
    readonly open: boolean; readonly poppedOut: boolean; readonly driving: boolean; readonly title?: string;
    /** The PTY id of the pane whose agent drives (its tool call names it — ELANOUS_EVENT_PANE); '' = not known. */
    readonly driver?: string;
    /** DESKTOP-BROWSER-FULL — the id of the last page browser request main acted on («elanous-cells request <id>» · '' =
     *  none yet); absent = an older main that does not number requests. */
    readonly answered?: string;
  };
  readonly files: { readonly open: boolean };
}

export function parseNativeCellsState(detail: unknown): NativeCellsState | null {
  if (!detail || typeof detail !== 'object') return null;
  const d = detail as { browser?: Record<string, unknown>; files?: Record<string, unknown> };
  if (!d.browser || !d.files) return null;
  return {
    browser: {
      open: d.browser.open === true, poppedOut: d.browser.poppedOut === true, driving: d.browser.driving === true,
      title: typeof d.browser.title === 'string' ? d.browser.title : '', driver: typeof d.browser.driver === 'string' ? d.browser.driver : '',
      ...(typeof d.browser.answered === 'string' ? { answered: d.browser.answered } : {}),
    },
    files: { open: d.files.open === true },
  };
}

/**
 * Fold the native state into the cells: the browser opening = a browser cell taking the focus (dual focus with the cell
 * that had it, on a wide window); popped out = out of the layout (kept, comes back on dock); closed = no cell. The agent
 * starting to drive pins the cell that asked for the browser (the companion, else the last non-browser focus, else the chat)
 * beside it; stopping goes back. The files cell follows the Files view the same way. Same object when nothing changed.
 */
export function reconcileNativeCells(state: CellState, native: NativeCellsState, policy: DesktopCellLayoutPolicy, chatId: string): CellState {
  // The desktop's own views always get their cell: they are on screen whatever the person's cell count.
  const roomy: DesktopCellLayoutPolicy = { ...policy, cells: { ...policy.cells, maxCells: Math.max(policy.cells.maxCells, state.cells.length + 2) } };
  policy = roomy;
  let s = state;
  const browser = s.cells.find((c) => c.id === BROWSER_CELL_ID);
  if (native.browser.open) {
    if (!browser) s = openCell(s, { id: BROWSER_CELL_ID, kind: 'browser', ...(native.browser.poppedOut ? { poppedOut: true } : {}) }, policy);
    else if (!!browser.poppedOut !== native.browser.poppedOut || browser.empty) s = updateCell(s, BROWSER_CELL_ID, { poppedOut: native.browser.poppedOut, empty: false });
  } else if (browser) {
    s = closeCell(s, BROWSER_CELL_ID);
  }
  const files = s.cells.find((c) => c.id === FILES_CELL_ID);
  if (native.files.open && !files) s = openCell(s, { id: FILES_CELL_ID, kind: 'files' }, policy);
  else if (!native.files.open && files) s = closeCell(s, FILES_CELL_ID);
  const browserIn = s.cells.some((c) => c.id === BROWSER_CELL_ID);
  if (native.browser.driving && browserIn && !s.driving) {
    // The driver: the cell whose PTY the agent's tool call named; else the cell that asked for the browser (its companion),
    // else the last narrow focus, else the chat.
    const named = native.browser.driver ? s.cells.find((c) => c.kind === 'terminal' && c.terminalId === native.browser.driver)?.id : undefined;
    const narrow = (id: string | null | undefined): id is string => !!id && s.cells.some((c) => c.id === id && c.kind !== 'browser' && c.kind !== 'files');
    const driver = [named, s.companion, s.focus, ...s.stripTop, chatId].find(narrow) ?? s.cells.find((c) => c.kind === 'chat' || c.kind === 'terminal')?.id;
    if (driver) s = startDriving(s, driver, BROWSER_CELL_ID);
  } else if (native.browser.driving && browserIn && s.driving && native.browser.driver) {
    // A different terminal took the wheel mid-drive: re-pin that one beside the browser (keeping what was before the drive).
    const named = s.cells.find((c) => c.kind === 'terminal' && c.terminalId === native.browser.driver)?.id;
    if (named && named !== s.driving.agent) s = startDriving(s, named, BROWSER_CELL_ID);
  } else if (!native.browser.driving && s.driving) {
    s = endDriving(s);
  }
  return s;
}

/** A stored screen cell: only a plain path of the app itself (it is framed on the shell's own origin). */
export function readScreenCell(raw: unknown): CellSpec['screen'] | undefined {
  const s = raw as { id?: unknown; label?: unknown; route?: unknown } | null | undefined;
  if (typeof s?.id !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(s.id) || typeof s.label !== 'string' || typeof s.route !== 'string') return undefined;
  return /^\/[a-z0-9-]+(?:\/[a-z0-9-]+)*$/.test(s.route) ? { id: s.id, label: s.label.slice(0, 60), route: s.route as `/${string}` } : undefined;
}

/** What an app cell remembers, read back: the id, the name and an https (or loopback http) address only. */
export function readAppCell(raw: unknown): CellSpec['app'] | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const a = raw as Record<string, unknown>;
  if (typeof a.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(a.id) || typeof a.name !== 'string' || typeof a.entry !== 'string') return undefined;
  let url: URL;
  try { url = new URL(a.entry); } catch { return undefined; }
  if (url.protocol !== 'https:' || url.username || url.password) return undefined;
  const allow = Array.isArray(a.allow) ? a.allow.filter((p): p is string => p === 'camera' || p === 'microphone') : [];
  return { id: a.id, name: a.name.slice(0, 60), entry: a.entry, allow: [...new Set(allow)] };
}

/** The frame's Permissions Policy: the devices the person allowed, every other device explicitly off. */
export function appFrameAllow(allow: readonly string[]): string {
  return (['camera', 'microphone'] as const).map((d) => (allow.includes(d) ? d : `${d} 'none'`)).join('; ');
}

/**
 * The frame's sandbox. Never `allow-top-navigation*` or `allow-popups-to-escape-sandbox`. `allow-same-origin` (the app keeps
 * its own storage and sign-in) only when ALL hold: the desktop window guards the frame's navigations and redirects
 * (apps/desktop/src/app-frame-guard.ts — it never lets a sub-frame land on the shell's origin), and the app is not on the
 * page's own origin. A browser tab has no such guard, so there the app always runs on an opaque origin.
 */
export function appFrameSandbox(entry: string, pageOrigin: string | null, navigationGuarded = false): string {
  const base = 'allow-scripts allow-forms allow-downloads allow-popups allow-modals';
  let origin: string | null = null;
  try { origin = new URL(entry).origin; } catch { origin = null; }
  return navigationGuarded && origin && pageOrigin && origin !== pageOrigin ? `${base} allow-same-origin` : base;
}

/** The name the shell gives an app cell's frame (the desktop guard hands its cross-origin hops to the browser cell). */
export const appFrameName = (appId: string): string => `elanous-app:${appId}`;

interface LayoutBounds { x: number; y: number; width: number; height: number }

export interface DesktopLayoutObservation {
  browserFull: boolean;
  exposedRegions: readonly string[];
  content: { width: number; height: number };
  app: LayoutBounds;
  /** Native views beside the app (the side panel) — on screen while the browser fills the desktop = a mode mix. */
  panels: Readonly<Record<string, LayoutBounds | null>>;
  /** Native views the page hosts as cells (browser · files), as Electron holds them — they belong on screen, inside the content. */
  cells?: Readonly<Record<string, LayoutBounds | null>>;
  minimum: { app: number; panel: number };
}

export function desktopLayoutFindings({ browserFull, exposedRegions, content, app, panels, cells = {}, minimum }: DesktopLayoutObservation) {
  const findings: Array<{ antigen: string; cause: string; evidence: string[] }> = [];
  const visible = Object.entries(panels).filter(([, bounds]) => bounds && bounds.width > 0 && bounds.height > 0);
  if (browserFull && (exposedRegions.length || visible.length)) {
    findings.push({ antigen: 'layout.mode-mixed', cause: 'side-visible', evidence: [...exposedRegions, ...visible.map(([id]) => id)] });
  }
  const overflow = Object.entries({ ...panels, ...Object.fromEntries(Object.entries(cells).map(([id, bounds]) => [`cell.${id}`, bounds])), app }).filter(([, bounds]) => bounds &&
    (!Object.values(bounds).every(Number.isFinite) || bounds.x < 0 || bounds.y < 0 || bounds.width < 0 || bounds.height < 0 ||
      bounds.x + bounds.width > content.width || bounds.y + bounds.height > content.height));
  if (overflow.length) findings.push({ antigen: 'layout.panel-overflow', cause: 'outside-content', evidence: overflow.map(([id, bounds]) => `${id} ${JSON.stringify(bounds)}`) });
  if (content.width >= minimum.app + minimum.panel && app.width < minimum.app) {
    findings.push({ antigen: 'layout.app-too-small', cause: 'below-minimum', evidence: [`app width ${app.width} < ${minimum.app}`] });
  }
  return findings;
}
