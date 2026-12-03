// ELS-RIGHTCLICK-SPLIT — the in-tab split model. Expected values are literals worked out by hand (rule 11: independent of the
// product's own arithmetic).
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  canSplit, dividerAt, dragDivider, equalize, leafAt, leavesOf, parsePaneSplitPolicy, parseSplitTree,
  pruneTree, removeLeaf, splitGeometry, splitLeaf, type SplitTree,
} from './pane-split.js';
import { paneSplitPolicyPath } from './pane-split-policy.js';

const POLICY = { minCols: 20, minRows: 4 };   // 출처: #42249 — hand-computed literal / graphs/policies/els-pane-split.yaml

test('split right then down: the tab pane stays the top-left leaf, the new panes go right / below', () => {
  const right = splitLeaf(undefined, 'pmain', 'pmain', 'right', 'pb');
  expect(right).toEqual({ kind: 'split', id: 's1', direction: 'horizontal', ratios: [0.5, 0.5], children: [
    { kind: 'pane', id: 'pmain', paneId: 'pmain' }, { kind: 'pane', id: 'pb', paneId: 'pb' }] });
  const down = splitLeaf(right, 'pmain', 'pb', 'down', 'pc');
  expect(leavesOf(down)).toEqual(['pmain', 'pb', 'pc']);
  const geo = splitGeometry(down, 81, 24);
  // 81 cols: 80 cells + 1 divider → 40 | 40 ; the right half 24 rows: 23 + 1 divider → 12 / 11 (allocateSpans rounds 11.5 up).
  expect(geo.leaves).toEqual([
    { pane: 'pmain', x: 0, y: 0, w: 40, h: 24 },
    { pane: 'pb', x: 41, y: 0, w: 40, h: 12 },
    { pane: 'pc', x: 41, y: 13, w: 40, h: 11 },
  ]);
  expect(geo.dividers).toEqual([
    { split: 's1', index: 1, orient: 'v', x: 40, y: 0, len: 24, start: 0, size: 81 },   // 출처: #42249 — hand-computed literal / graphs/policies/els-pane-split.yaml
    { split: 's2', index: 1, orient: 'h', x: 41, y: 12, len: 40, start: 0, size: 24 },   // 출처: #42249 — hand-computed literal / graphs/policies/els-pane-split.yaml
  ]);
});

test('splitting again in the same direction makes a sibling that shares the target share', () => {
  const one = splitLeaf(undefined, 'pmain', 'pmain', 'right', 'pb');
  const two = splitLeaf(one, 'pmain', 'pb', 'right', 'pc');
  expect(two.kind === 'split' && two.ratios).toEqual([0.5, 0.25, 0.25]);
  expect(leavesOf(two)).toEqual(['pmain', 'pb', 'pc']);
});

test('a pane not in the tab or already in it is refused', () => {
  expect(() => splitLeaf(undefined, 'pmain', 'pzzz', 'right', 'pb')).toThrow('not in this tab');
  const one = splitLeaf(undefined, 'pmain', 'pmain', 'right', 'pb');
  expect(() => splitLeaf(one, 'pmain', 'pmain', 'down', 'pb')).toThrow('already in this tab');
});

test('remove a leaf: a split with one child left collapses; only the tab pane left = no split', () => {
  const tree = splitLeaf(splitLeaf(undefined, 'pmain', 'pmain', 'right', 'pb'), 'pmain', 'pb', 'down', 'pc');
  const less = removeLeaf(tree, 'pc');
  expect(less).toEqual({ kind: 'split', id: 's1', direction: 'horizontal', ratios: [0.5, 0.5], children: [
    { kind: 'pane', id: 'pmain', paneId: 'pmain' }, { kind: 'pane', id: 'pb', paneId: 'pb' }] });
  expect(removeLeaf(less, 'pb')).toBeUndefined();
  expect(pruneTree(tree, (pane) => pane !== 'pb')).toEqual({ kind: 'split', id: 's1', direction: 'horizontal', ratios: [0.5, 0.5], children: [
    { kind: 'pane', id: 'pmain', paneId: 'pmain' }, { kind: 'pane', id: 'pc', paneId: 'pc' }] });
});

test('hit-testing: leaves, the divider cell, its grab zone, nothing past it', () => {
  const geo = splitGeometry(splitLeaf(undefined, 'pmain', 'pmain', 'right', 'pb'), 81, 24);
  expect(leafAt(geo, 0, 0)?.pane).toBe('pmain');
  expect(leafAt(geo, 41, 5)?.pane).toBe('pb');
  expect(leafAt(geo, 40, 5)).toBeUndefined();                    // the divider column
  expect(dividerAt(geo, 40, 5, 0)?.split).toBe('s1');
  expect(dividerAt(geo, 39, 5, 1)?.split).toBe('s1');
  expect(dividerAt(geo, 41, 5, 1)?.split).toBe('s1');
  expect(dividerAt(geo, 38, 5, 1)).toBeUndefined();
  expect(dividerAt(geo, 41, 5, 0)).toBeUndefined();
});

test('drag math: the divider follows the pointer; each side keeps its minimum', () => {
  const tree = splitLeaf(undefined, 'pmain', 'pmain', 'right', 'pb');
  const line = splitGeometry(tree, 81, 24).dividers[0]!;
  const moved = dragDivider(tree, line, 30, POLICY);               // the left pane gets 30 cells, the right 50
  expect(splitGeometry(moved, 81, 24).leaves.map((one) => one.w)).toEqual([30, 50]);
  const tooFarLeft = dragDivider(tree, line, 3, POLICY);           // clamped at min_cols 20
  expect(splitGeometry(tooFarLeft, 81, 24).leaves.map((one) => one.w)).toEqual([20, 60]);
  const tooFarRight = dragDivider(tree, line, 79, POLICY);
  expect(splitGeometry(tooFarRight, 81, 24).leaves.map((one) => one.w)).toEqual([60, 20]);
  expect(dragDivider(tree, { split: 'nope', index: 1, start: 0, size: 81 }, 30, POLICY)).toBe(tree);   // 출처: #42249 — hand-computed literal / graphs/policies/els-pane-split.yaml
});

test('drag math on rows: a nested split keeps the rows its own children need', () => {
  const tree = splitLeaf(splitLeaf(undefined, 'pmain', 'pmain', 'down', 'pb'), 'pmain', 'pb', 'down', 'pc');
  // 3 stacked panes in 30 rows: 28 cells + 2 dividers.
  const line = splitGeometry(tree, 80, 30).dividers[0]!;
  const moved = dragDivider(tree, line, 0, POLICY);                // pmain clamped at min_rows 4
  expect(splitGeometry(moved, 80, 30).leaves.map((one) => one.h)[0]).toBe(4);
});

test('double click equalizes the split', () => {
  const tree = dragDivider(splitLeaf(undefined, 'pmain', 'pmain', 'right', 'pb'), { split: 's1', index: 1, start: 0, size: 81 }, 25, POLICY);   // 출처: #42249 — hand-computed literal / graphs/policies/els-pane-split.yaml
  expect(splitGeometry(equalize(tree, 's1'), 81, 24).leaves.map((one) => one.w)).toEqual([40, 40]);
});

test('canSplit: both halves keep the minimum (narrow terminals grey the item out)', () => {
  expect(canSplit({ w: 41, h: 9 }, 'right', POLICY)).toBe(true);
  expect(canSplit({ w: 40, h: 9 }, 'right', POLICY)).toBe(false);
  expect(canSplit({ w: 40, h: 9 }, 'down', POLICY)).toBe(true);
  expect(canSplit({ w: 40, h: 8 }, 'down', POLICY)).toBe(false);
});

test('persistence: a remembered tree reads back with its ratios; anything malformed is «no split»', () => {
  const tree = dragDivider(splitLeaf(undefined, 'pmain', 'pmain', 'right', 'pb'), { split: 's1', index: 1, start: 0, size: 81 }, 30, POLICY);   // 출처: #42249 — hand-computed literal / graphs/policies/els-pane-split.yaml
  const raw = JSON.parse(JSON.stringify(tree)) as unknown;
  expect(parseSplitTree(raw, 'pmain')).toEqual(tree as SplitTree);
  expect(splitGeometry(parseSplitTree(raw, 'pmain')!, 81, 24).leaves.map((one) => one.w)).toEqual([30, 50]);
  expect(parseSplitTree(raw, 'pother')).toBeUndefined();          // not this tab's tree
  expect(parseSplitTree({ kind: 'split', id: 's1', direction: 'diagonal', ratios: [1, 1], children: [] }, 'pmain')).toBeUndefined();
  expect(parseSplitTree({ kind: 'split', id: 's1', direction: 'horizontal', ratios: [1, -1], children: [{ kind: 'pane', paneId: 'pmain' }, { kind: 'pane', paneId: 'pb' }] }, 'pmain')).toBeUndefined();
  expect(parseSplitTree({ kind: 'split', id: 's1', direction: 'horizontal', ratios: [1, 1], children: [{ kind: 'pane', paneId: 'pmain' }, { kind: 'pane', paneId: 'pmain' }] }, 'pmain')).toBeUndefined();
  expect(parseSplitTree({ kind: 'pane', paneId: 'pmain' }, 'pmain')).toBeUndefined();
  expect(parseSplitTree('junk', 'pmain')).toBeUndefined();
});

test('policy: the shipped pack reads as the numbers written in it; a malformed pack names the field', () => {
  // 출처: graphs/policies/els-pane-split.yaml (this PR) — literals.
  expect(parsePaneSplitPolicy(readFileSync(paneSplitPolicyPath(), 'utf8'))).toEqual({ minCols: 20, minRows: 4, dividerGrab: 1, doubleClickMs: 400, menuCols: 30 });   // 출처: #42249 — hand-computed literal / graphs/policies/els-pane-split.yaml
  expect(() => parsePaneSplitPolicy('version: 1\npane_split: { min_cols: 0, min_rows: 4, divider_grab_cells: 1, double_click_ms: 400, menu_cols: 30 }')).toThrow('pane_split.min_cols');
  expect(() => parsePaneSplitPolicy('version: 2')).toThrow('version must be 1');
});
