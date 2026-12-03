// DESKTOP-PANE-SPLIT — the terminal page's split (right-click menu, divider drag clamp, per-tab persistence) and its wiring.
// Expected values are literals worked out by hand (rule 11: independent of the product's arithmetic).
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import policyPack from '../../../../../graphs/policies/els-pane-split.yaml';
import modePack from '../../../../../graphs/policies/els-layout-modes.yaml';
import {
  applyPaneMenuAction,
  desktopLayoutMode,
  parseDesktopLayoutModes,
  dividerAtPx,
  dragDividerPx,
  hasNativePaneMenu,
  isDoubleClick,
  isSplitTerminalId,
  leavePaneMenuRequest,
  loadSplitTrees,
  newSplitTerminalId,
  paneMenuContextFor,
  parseDesktopPaneSplitPolicy,
  saveSplitTree,
  splitGeometry,
  SPLIT_STORAGE_KEY,
  type SplitTree,
} from './pane-split-state';

const REPO = join(import.meta.dir, '..', '..', '..', '..', '..');
// graphs/policies/els-pane-split.yaml (desktop_pane_split + pane_split.double_click_ms) — hand-copied literal
const POLICY = { minWidthPx: 160, minHeightPx: 80, handlePx: 6, doubleClickMs: 400 };   // 출처: #42253 — graphs/policies/els-pane-split.yaml

const sideBySide: SplitTree = {
  kind: 'split', id: 's1', direction: 'horizontal', ratios: [0.5, 0.5],
  children: [{ kind: 'pane', id: 'term-a', paneId: 'term-a' }, { kind: 'pane', id: 'split-b', paneId: 'split-b' }],
};

function fakeStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
}

describe('policy pack', () => {
  test('the desktop numbers come from graphs/policies/els-pane-split.yaml — as text (webpack) and as a document (bun)', () => {
    expect(parseDesktopPaneSplitPolicy(readFileSync(join(REPO, 'graphs', 'policies', 'els-pane-split.yaml'), 'utf8'))).toEqual(POLICY);
    expect(parseDesktopPaneSplitPolicy(policyPack)).toEqual(POLICY);
  });
  test('a malformed pack is refused with the field named (the split stays off — no guessed numbers)', () => {
    expect(() => parseDesktopPaneSplitPolicy('version: 1\npane_split: { double_click_ms: 400 }\ndesktop_pane_split: { min_width_px: 0, min_height_px: 80, handle_px: 6 }'))
      .toThrow('desktop_pane_split.min_width_px');
    expect(() => parseDesktopPaneSplitPolicy('version: 2')).toThrow('version must be 1');
  });
});

describe('desktop mode table', () => {
  test('the shipped table works as bundler text and parsed YAML, including mouse ownership', () => {
    for (const raw of [modePack, readFileSync(join(REPO, 'graphs', 'policies', 'els-layout-modes.yaml'), 'utf8')]) {
      const table = parseDesktopLayoutModes(raw);
      const base = { view: 'tab', popup_focused: false, pane_mouse: false, on_split_shell: false, narrow: false } as const;
      expect(desktopLayoutMode(table, base).rightClick).toBe('menu');
      expect(desktopLayoutMode(table, { ...base, pane_mouse: true }).rightClick).toBe('pane');
      expect(desktopLayoutMode(table, { ...base, pane_mouse: true, on_split_shell: true }).rightClick).toBe('menu');
      expect(desktopLayoutMode(table, { ...base, view: 'tile' }).split.enabled).toBe(false);
    }
  });
  test('uses the supplied table for menu routing and split availability', () => {
    const table = parseDesktopLayoutModes(`version: 1\nrows:\n  - { id: custom, when: { view: tab }, right_click: menu, split: off, side: on, reason: 'Policy says no' }\n`);
    const state = { view: 'tab', popup_focused: false, pane_mouse: false, on_split_shell: false, narrow: false } as const;
    expect(desktopLayoutMode(table, state)).toEqual({ row: 'custom', rightClick: 'menu', split: { enabled: false, reason: 'Policy says no' }, side: { enabled: true, reason: '' } });
    expect(paneMenuContextFor(undefined, 'term-a', 'term-a', 800, 600, POLICY, false)).toEqual({ canSplitRight: false, canSplitDown: false, canClose: false, canRename: false });
    expect(() => parseDesktopLayoutModes('version: 2')).toThrow('version must be 1');
  });
});

describe('right-click menu → split', () => {
  test('one pane: room to split right needs 2 × 160 + 1 px wide, down needs 2 × 80 + 1 px tall', () => {
    expect(paneMenuContextFor(undefined, 'term-a', 'term-a', 321, 161, POLICY)).toEqual({ canSplitRight: true, canSplitDown: true, canClose: false, canRename: false });
    expect(paneMenuContextFor(undefined, 'term-a', 'term-a', 320, 160, POLICY)).toEqual({ canSplitRight: false, canSplitDown: false, canClose: false, canRename: false });
  });

  test('Split right puts a new shell beside the clicked pane and asks for it to be spawned', () => {
    const context = paneMenuContextFor(undefined, 'term-a', 'term-a', 800, 600, POLICY);
    const outcome = applyPaneMenuAction(undefined, 'term-a', 'term-a', 'split-right', context, 'split-b');
    expect(outcome).toEqual({ tree: sideBySide, spawn: 'split-b' });
  });

  test('Split down on the split shell stacks a third shell under it', () => {
    const context = paneMenuContextFor(sideBySide, 'term-a', 'split-b', 801, 600, POLICY);
    expect(context.canSplitDown).toBe(true);
    const outcome = applyPaneMenuAction(sideBySide, 'term-a', 'split-b', 'split-down', context, 'split-c');
    expect(outcome.spawn).toBe('split-c');
    expect(outcome.tree).toEqual({
      kind: 'split', id: 's1', direction: 'horizontal', ratios: [0.5, 0.5],
      children: [
        { kind: 'pane', id: 'term-a', paneId: 'term-a' },
        { kind: 'split', id: 's2', direction: 'vertical', ratios: [0.5, 0.5], children: [
          { kind: 'pane', id: 'split-b', paneId: 'split-b' }, { kind: 'pane', id: 'split-c', paneId: 'split-c' },
        ] },
      ],
    });
  });

  test('Close pane removes a split shell (and destroys it); the tab\'s own pane is not closable here', () => {
    const onShell = paneMenuContextFor(sideBySide, 'term-a', 'split-b', 801, 600, POLICY);
    expect(onShell.canClose).toBe(true);
    expect(applyPaneMenuAction(sideBySide, 'term-a', 'split-b', 'close', onShell, 'unused')).toEqual({ tree: undefined, destroy: 'split-b' });
    const onMain = paneMenuContextFor(sideBySide, 'term-a', 'term-a', 801, 600, POLICY);
    expect(onMain.canClose).toBe(false);
    expect(applyPaneMenuAction(sideBySide, 'term-a', 'term-a', 'close', onMain, 'unused')).toEqual({ tree: sideBySide });
  });

  test('a stale pick (greyed item, unknown pane) changes nothing', () => {
    const tooSmall = paneMenuContextFor(undefined, 'term-a', 'term-a', 300, 100, POLICY);
    expect(applyPaneMenuAction(undefined, 'term-a', 'term-a', 'split-right', tooSmall, 'split-x')).toEqual({ tree: undefined });
    expect(applyPaneMenuAction(sideBySide, 'term-a', 'split-zz', 'close', { canSplitRight: true, canSplitDown: true, canClose: true, canRename: false }, 'x'))
      .toEqual({ tree: sideBySide });
  });

  test('split shells carry their own prefix so the tab bar can skip them', () => {
    expect(newSplitTerminalId(0, 0)).toBe('split-00000');
    expect(newSplitTerminalId(36, 0.5)).toBe('split-10i000');
    expect(isSplitTerminalId('split-10i000')).toBe(true);
    expect(isSplitTerminalId('term-abc')).toBe(false);
  });
});

describe('divider drag', () => {
  // 801 px wide: 800 px for the two panes + the 1 px divider → 400 | 400, divider at x = 400.
  test('geometry and grab strip (6 px → 3 px either side)', () => {
    const geometry = splitGeometry(sideBySide, 801, 300);
    expect(geometry.leaves).toEqual([
      { pane: 'term-a', x: 0, y: 0, w: 400, h: 300 },
      { pane: 'split-b', x: 401, y: 0, w: 400, h: 300 },
    ]);
    expect(dividerAtPx(geometry, 403, 10, POLICY)?.split).toBe('s1');
    expect(dividerAtPx(geometry, 404, 10, POLICY)).toBeUndefined();
  });

  test('dragging moves the divider and clamps each side at 160 px', () => {
    const divider = splitGeometry(sideBySide, 801, 300).dividers[0]!;
    const ratiosAt = (pointer: number) => (dragDividerPx(sideBySide, divider, pointer, POLICY) as { ratios: readonly number[] }).ratios;
    expect(ratiosAt(300)).toEqual([0.375, 0.625]);   // 300 / 800 · 500 / 800
    expect(ratiosAt(50)).toEqual([0.2, 0.8]);        // clamped: 160 / 800 · 640 / 800
    expect(ratiosAt(790)).toEqual([0.8, 0.2]);       // clamped: 640 / 800 · 160 / 800
  });

  test('a second press on the same divider within 400 ms is a double click (equalize)', () => {
    expect(isDoubleClick({ split: 's1', at: 1000 }, 's1', 1400, POLICY)).toBe(true);
    expect(isDoubleClick({ split: 's1', at: 1000 }, 's1', 1401, POLICY)).toBe(false);
    expect(isDoubleClick({ split: 's2', at: 1000 }, 's1', 1100, POLICY)).toBe(false);
    expect(isDoubleClick(null, 's1', 1100, POLICY)).toBe(false);
  });
});

describe('persistence (per tab)', () => {
  test('a saved tree reads back under its tab; forgetting removes it', () => {
    const storage = fakeStorage();
    const saved = saveSplitTree(storage, {}, 'term-a', sideBySide);
    expect(JSON.parse(storage.data.get('elanous.webterm.splitTrees.v1')!)).toEqual({ 'term-a': sideBySide });
    expect(SPLIT_STORAGE_KEY).toBe('elanous.webterm.splitTrees.v1');
    expect(loadSplitTrees(storage)).toEqual({ 'term-a': sideBySide });
    saveSplitTree(storage, saved, 'term-a', undefined);
    expect(loadSplitTrees(storage)).toEqual({});
  });

  test('read back fail-closed: bad JSON, a tree not led by its tab, broken ratios → no split', () => {
    expect(loadSplitTrees(fakeStorage({ 'elanous.webterm.splitTrees.v1': '{oops' }))).toEqual({});
    expect(loadSplitTrees(fakeStorage({ 'elanous.webterm.splitTrees.v1': JSON.stringify({ 'term-z': sideBySide }) }))).toEqual({});
    const broken = { ...sideBySide, ratios: [0.5, -1] };
    expect(loadSplitTrees(fakeStorage({ 'elanous.webterm.splitTrees.v1': JSON.stringify({ 'term-a': broken }) }))).toEqual({});
    expect(loadSplitTrees(null)).toEqual({});
  });

  test('a storage that throws keeps the on-screen tree', () => {
    const throwing = { getItem: () => null, setItem: () => { throw new Error('quota'); } };
    expect(saveSplitTree(throwing, {}, 'term-a', sideBySide)).toEqual({ 'term-a': sideBySide });
  });
});

describe('desktop native menu handshake (page side)', () => {
  test('only a page the desktop app flagged uses the native menu; the request is left on window', () => {
    const win: Record<string, unknown> = {};
    expect(hasNativePaneMenu(win)).toBe(false);
    win.__elanousNativePaneMenu = true;
    expect(hasNativePaneMenu(win)).toBe(true);
    leavePaneMenuRequest(win, { token: 't1', pane: 'term-a', canSplitRight: true, canSplitDown: false, canClose: false, canRename: false });
    expect(win.__elanousPaneMenuRequest).toEqual({ token: 't1', pane: 'term-a', canSplitRight: true, canSplitDown: false, canClose: false, canRename: false });
  });
});

describe('wiring (source contract — the panel is a client component without a DOM harness)', () => {
  const read = (...parts: string[]) => readFileSync(join(import.meta.dir, ...parts), 'utf8');
  test('the pane layout opens the menu on right-click, places split panes and draws the dividers', () => {
    const panel = read('TerminalPanel.tsx');
    expect(panel).toContain('split.onPaneContextMenu(activeId, terminalId, event, area)');
    expect(panel).toContain('<SplitDividers tab={activeId}');
    expect(panel).toContain('cwd={split?.cwdFor(terminalId)}');
    expect(panel).toContain('split={paneSplit}');
    expect(panel).toContain("send('terminal/destroy', { sessionId, terminalId: id })");
  });
  test('the tab bar never turns a split shell into a tab', () => {
    expect(read('TerminalTabs.tsx')).toContain('if (isSplitTerminalId(id)) continue;');
  });
  test('the model is imported from els, not copied', () => {
    const state = read('pane-split-state.ts');
    expect(state).toContain("from '../../../../../src/els/pane-split'");
    expect(state).toContain("from '../../../../../src/els/pane-menu-items'");
    expect(readFileSync(join(REPO, 'src', 'els', 'pane-split.ts'), 'utf8')).not.toContain("from 'node:");
  });
  test('the desktop menu reads the shared mode pack and gates the actual menu context', () => {
    const panel = read('SplitPanes.tsx');
    expect(panel).toContain("import layoutModesPack from '../../../../../graphs/policies/els-layout-modes.yaml'");
    expect(panel).toContain('parseDesktopLayoutModes(layoutModesPack)');
    expect(panel).toContain('desktopLayoutMode(modes, {');
    expect(panel).toContain("mode.rightClick !== 'menu'");
    expect(panel).toContain('policy, mode.split.enabled)');
  });
  test('the static export reads the policy pack as text', () => {
    expect(readFileSync(join(REPO, 'apps', 'pwa', 'next.config.ts'), 'utf8')).toContain("type: 'asset/source'");
  });
});
