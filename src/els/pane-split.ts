// ELS-RIGHTCLICK-SPLIT (대표 12-03 17:5x «herdr 처럼 오른쪽 클릭 → 수평·수직 분할 · 창 경계를 끌면 크기 조절») — the in-tab split
// model, pure. One tab (keyed by its own pane) holds a tree of panes: the tab's pane plus shell panes split off it. The tree
// is THE layout-api tree (LayoutNode: `horizontal` = children side by side, `vertical` = stacked) and its spans come from the
// same allocateSpans — only the 1-cell dividers between children are this file's (the drag handle needs a cell to grab).
//
// Invariant: splits only ever put the new pane to the RIGHT of or BELOW the clicked one, so the tab's own pane is always the
// top-left leaf — the attach app keeps drawing it where it always did (its PTY just gets the leaf's size) and the split panes
// are boxes spliced beside it.
//
// The numbers (min pane size, the divider's grab zone, the menu width) are policy: graphs/policies/els-pane-split.yaml.

// No node: imports — the desktop PWA's split view (apps/pwa/src/components/terminal/pane-split-state.ts) bundles this file
// into the browser. Reading the policy FILE lives in pane-split-policy.ts.
import { parse } from 'yaml';
import { allocateSpans, type LayoutNode, type LayoutSplitNode } from './layout-api';   // extensionless: the PWA's webpack does not map .js → .ts

/** The reserved workspace that holds split-off shell panes (never listed, tabbed or tiled — the popup / side shell pattern). */
export const SPLIT_WS = 'els-split';

export type SplitTree = LayoutNode;
/** «Split right» puts the new pane beside (a vertical divider) · «Split down» under (a horizontal divider). */
export type SplitSide = 'right' | 'down';

export interface PaneSplitPolicy {
  /** A pane keeps at least this many columns / rows; a split or a drag that would go below is refused / clamped. */
  readonly minCols: number;
  readonly minRows: number;
  /** Cells on each side of a divider that still grab it (0 = the divider cell only). */
  readonly dividerGrab: number;
  /** Two presses on a divider within this many ms = a double click (equalize). */
  readonly doubleClickMs: number;
  /** The right-click menu's width in cells (clipped to the terminal). */
  readonly menuCols: number;
}

export interface LeafRect { readonly pane: string; readonly x: number; readonly y: number; readonly w: number; readonly h: number }
/** A divider between child `index - 1` and child `index` of split `split`: `v` = a column (side by side), `h` = a row. */
export interface DividerRect {
  readonly split: string; readonly index: number; readonly orient: 'v' | 'h';
  readonly x: number; readonly y: number; readonly len: number;
  /** The split's own box along the drag axis (start cell and size) — the drag maps the pointer into it. */
  readonly start: number; readonly size: number;
}
export interface SplitGeometry { readonly leaves: readonly LeafRect[]; readonly dividers: readonly DividerRect[] }

const leaf = (pane: string): LayoutNode => ({ kind: 'pane', id: pane, paneId: pane });
const dirOf = (side: SplitSide): LayoutSplitNode['direction'] => side === 'right' ? 'horizontal' : 'vertical';

export function leavesOf(tree: SplitTree | undefined): string[] {
  if (!tree) return [];
  return tree.kind === 'pane' ? [tree.paneId] : tree.children.flatMap((child) => leavesOf(child));
}

const splitIds = (tree: SplitTree): string[] => tree.kind === 'pane' ? [] : [tree.id, ...tree.children.flatMap(splitIds)];
const freshSplitId = (tree: SplitTree): string => { const used = new Set(splitIds(tree)); let n = 1; while (used.has(`s${n}`)) n++; return `s${n}`; };

/** Split `target` (a leaf of the tab `main`): the new pane goes to its right or below it. Inside a split of the same direction
 *  the new pane becomes the target's next sibling and the two share the target's old share (herdr / tmux behaviour). */
export function splitLeaf(tree: SplitTree | undefined, main: string, target: string, side: SplitSide, pane: string): SplitTree {
  const root = tree ?? leaf(main);
  if (!leavesOf(root).includes(target)) throw new Error(`pane ${target} is not in this tab`);
  if (leavesOf(root).includes(pane)) throw new Error(`pane ${pane} is already in this tab`);
  const direction = dirOf(side);
  const id = freshSplitId(root);
  const visit = (node: SplitTree): SplitTree => {
    if (node.kind === 'pane') return node.paneId === target ? { kind: 'split', id, direction, ratios: [0.5, 0.5], children: [node, leaf(pane)] } : node;
    const at = node.children.findIndex((child) => child.kind === 'pane' && child.paneId === target);
    if (at >= 0 && node.direction === direction) {
      const half = node.ratios[at]! / 2;
      const ratios = [...node.ratios.slice(0, at), half, half, ...node.ratios.slice(at + 1)];
      const children = [...node.children.slice(0, at + 1), leaf(pane), ...node.children.slice(at + 1)];
      return { ...node, ratios, children };
    }
    return { ...node, children: node.children.map(visit) };
  };
  return visit(root);
}

/** Take `pane` out; a split left with one child collapses into it. undefined = only the tab's own pane is left (no split). */
export function removeLeaf(tree: SplitTree | undefined, pane: string): SplitTree | undefined {
  if (!tree) return undefined;
  const visit = (node: SplitTree): SplitTree | undefined => {
    if (node.kind === 'pane') return node.paneId === pane ? undefined : node;
    const kept: { child: SplitTree; ratio: number }[] = [];
    node.children.forEach((child, at) => { const next = visit(child); if (next) kept.push({ child: next, ratio: node.ratios[at]! }); });
    if (kept.length === 0) return undefined;
    if (kept.length === 1) return kept[0]!.child;
    const sum = kept.reduce((total, one) => total + one.ratio, 0);
    return { ...node, children: kept.map((one) => one.child), ratios: kept.map((one) => one.ratio / sum) };
  };
  const next = visit(tree);
  return next && next.kind === 'pane' ? undefined : next;
}

/** Cells for each child of a split of `total` cells with n-1 one-cell dividers. */
function spans(total: number, ratios: readonly number[], dividerWidth = 1): number[] {
  const room = Math.max(ratios.length, total - (ratios.length - 1) * dividerWidth);
  return allocateSpans(room, ratios);
}

/** Every leaf's box and every divider, inside a w × h area (0-based, area-relative). */
export function splitGeometry(tree: SplitTree, w: number, h: number, dividerWidth: 0 | 1 = 1): SplitGeometry {
  const leaves: LeafRect[] = [];
  const dividers: DividerRect[] = [];
  const visit = (node: SplitTree, x: number, y: number, width: number, height: number): void => {
    if (node.kind === 'pane') { leaves.push({ pane: node.paneId, x, y, w: width, h: height }); return; }
    const across = node.direction === 'horizontal';
    const sizes = spans(across ? width : height, node.ratios, dividerWidth);
    let at = across ? x : y;
    node.children.forEach((child, index) => {
      if (index > 0) {
        dividers.push(across
          ? { split: node.id, index, orient: 'v', x: at, y, len: height, start: x, size: width }
          : { split: node.id, index, orient: 'h', x, y: at, len: width, start: y, size: height });
        at += dividerWidth;
      }
      const size = sizes[index]!;
      if (across) visit(child, at, y, size, height); else visit(child, x, at, width, size);
      at += size;
    });
  };
  visit(tree, 0, 0, Math.max(1, w), Math.max(1, h));
  return { leaves, dividers };
}

/** The leaf under an area cell (0-based), undefined on a divider. */
export function leafAt(geometry: SplitGeometry, x: number, y: number): LeafRect | undefined {
  return geometry.leaves.find((one) => x >= one.x && x < one.x + one.w && y >= one.y && y < one.y + one.h);
}

/** The divider a press at an area cell grabs (`grab` cells either side count too — the nearest divider wins). */
export function dividerAt(geometry: SplitGeometry, x: number, y: number, grab: number): DividerRect | undefined {
  let best: { one: DividerRect; d: number } | undefined;
  for (const one of geometry.dividers) {
    const along = one.orient === 'v' ? y >= one.y && y < one.y + one.len : x >= one.x && x < one.x + one.len;
    if (!along) continue;
    const d = one.orient === 'v' ? Math.abs(x - one.x) : Math.abs(y - one.y);
    if (d <= grab && (!best || d < best.d)) best = { one, d };
  }
  return best?.one;
}

const findSplit = (tree: SplitTree, id: string): LayoutSplitNode | undefined => {
  if (tree.kind === 'pane') return undefined;
  if (tree.id === id) return tree;
  for (const child of tree.children) { const hit = findSplit(child, id); if (hit) return hit; }
  return undefined;
};
const withRatios = (tree: SplitTree, id: string, ratios: readonly number[]): SplitTree => tree.kind === 'pane' ? tree
  : tree.id === id ? { ...tree, ratios: [...ratios] } : { ...tree, children: tree.children.map((child) => withRatios(child, id, ratios)) };

/** Smallest cells a child needs along `orient` (nested splits need their own children's minimums and dividers). */
function minAlong(node: SplitTree, across: boolean, policy: Pick<PaneSplitPolicy, 'minCols' | 'minRows'>): number {
  if (node.kind === 'pane') return across ? policy.minCols : policy.minRows;
  const mine = node.children.map((child) => minAlong(child, across, policy));
  return (node.direction === 'horizontal') === across ? mine.reduce((a, b) => a + b, 0) + node.children.length - 1 : Math.max(...mine);
}

/** The fewest columns the whole tree needs (every pane at min_cols, dividers included). */
export function treeMinCols(tree: SplitTree, policy: Pick<PaneSplitPolicy, 'minCols' | 'minRows'>): number { return minAlong(tree, true, policy); }

/** Drag divider `index` of split `id` so it sits at area cell `pointer` (along the drag axis). Only the two children beside
 *  the divider change; each keeps at least its minimum. The tree comes back unchanged when the split is unknown. */
export function dragDivider(tree: SplitTree, divider: Pick<DividerRect, 'split' | 'index' | 'start' | 'size'>, pointer: number, policy: Pick<PaneSplitPolicy, 'minCols' | 'minRows'>): SplitTree {
  const node = findSplit(tree, divider.split);
  if (!node || divider.index < 1 || divider.index >= node.children.length) return tree;
  const across = node.direction === 'horizontal';
  const sizes = spans(divider.size, node.ratios);
  const before = sizes.slice(0, divider.index - 1).reduce((a, b) => a + b, 0) + (divider.index - 1);   // cells (and dividers) left of the pair
  const pair = sizes[divider.index - 1]! + sizes[divider.index]!;
  const minA = minAlong(node.children[divider.index - 1]!, across, policy);
  const minB = minAlong(node.children[divider.index]!, across, policy);
  if (pair < minA + minB) return tree;                            // no room to move at all
  const want = pointer - divider.start - before;                  // cells the first of the pair would get
  const a = Math.max(minA, Math.min(pair - minB, want));
  const room = sizes.reduce((x, y) => x + y, 0);
  const ratios = sizes.map((size, at) => (at === divider.index - 1 ? a : at === divider.index ? pair - a : size) / room);
  return withRatios(tree, node.id, ratios);
}

/** Double click on a divider: every child of that split gets the same share. */
export function equalize(tree: SplitTree, id: string): SplitTree {
  const node = findSplit(tree, id);
  return node ? withRatios(tree, id, node.children.map(() => 1 / node.children.length)) : tree;
}

/** Can `leafRect` be split this way and keep both halves at their minimum? */
export function canSplit(rect: Pick<LeafRect, 'w' | 'h'>, side: SplitSide, policy: Pick<PaneSplitPolicy, 'minCols' | 'minRows'>): boolean {
  return side === 'right' ? rect.w >= policy.minCols * 2 + 1 : rect.h >= policy.minRows * 2 + 1;
}

/** Drop leaves whose pane is gone (`alive` = the tab pane and the live split panes). undefined = nothing left to split. */
export function pruneTree(tree: SplitTree | undefined, alive: (pane: string) => boolean): SplitTree | undefined {
  let next = tree;
  for (const pane of leavesOf(tree)) if (!alive(pane)) next = removeLeaf(next, pane);
  return next;
}

/** A remembered tree (ui.json) read back fail-closed: anything malformed is «no split». `main` must be its top-left leaf. */
export function parseSplitTree(raw: unknown, main: string): SplitTree | undefined {
  const seen = new Set<string>();
  const visit = (node: unknown): SplitTree | undefined => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return undefined;
    const one = node as Record<string, unknown>;
    if (one.kind === 'pane') {
      if (typeof one.paneId !== 'string' || !one.paneId || seen.has(one.paneId)) return undefined;
      seen.add(one.paneId);
      return leaf(one.paneId);
    }
    if (one.kind !== 'split' || typeof one.id !== 'string' || (one.direction !== 'horizontal' && one.direction !== 'vertical')) return undefined;
    if (!Array.isArray(one.children) || !Array.isArray(one.ratios) || one.children.length < 2 || one.ratios.length !== one.children.length) return undefined;
    const ratios = one.ratios.map(Number);
    if (ratios.some((r) => !Number.isFinite(r) || r <= 0)) return undefined;
    const children = one.children.map(visit);
    if (children.some((child) => !child)) return undefined;
    const sum = ratios.reduce((a, b) => a + b, 0);
    return { kind: 'split', id: one.id, direction: one.direction, ratios: ratios.map((r) => r / sum), children: children as SplitTree[] };
  };
  const tree = visit(raw);
  if (!tree || tree.kind === 'pane' || leavesOf(tree)[0] !== main) return undefined;
  return tree;
}

// ---- policy (graphs/policies/els-pane-split.yaml · the file is read by pane-split-policy.ts) ----
const positiveInt = (value: unknown, field: string, zero = false): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < (zero ? 0 : 1)) throw new Error(`els-pane-split policy: ${field} must be a ${zero ? 'non-negative' : 'positive'} integer`);
  return value;
};

export function parsePaneSplitPolicy(text: string): PaneSplitPolicy {
  const raw = parse(text) as { version?: unknown; pane_split?: Record<string, unknown> } | null;
  if (!raw || typeof raw !== 'object' || raw.version !== 1) throw new Error('els-pane-split policy: version must be 1');
  const body = raw.pane_split ?? {};
  return {
    minCols: positiveInt(body.min_cols, 'pane_split.min_cols'),
    minRows: positiveInt(body.min_rows, 'pane_split.min_rows'),
    dividerGrab: positiveInt(body.divider_grab_cells, 'pane_split.divider_grab_cells', true),
    doubleClickMs: positiveInt(body.double_click_ms, 'pane_split.double_click_ms'),
    menuCols: positiveInt(body.menu_cols, 'pane_split.menu_cols'),
  };
}
