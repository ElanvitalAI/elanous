import { expect, test } from 'bun:test';
import {
  chooseLauncher,
  clampPaneRatio,
  closePane,
  defaultLauncher,
  focusNeighbor,
  gridColumns,
  initialPaneLayout,
  layoutWithNewPane,
  launcherForKey,
  launcherStartLine,
  loadPaneLayout,
  paneKeyAction,
  paneLayoutStorageKey,
  paneLeaves,
  paneRects,
  paneStatus,
  parseTerminalPanesCommand,
  withRecentSsh,
  pickedLauncherToStart,
  projectTerminalRows,
  readPaneLayout,
  savePaneLayout,
  setSplitRatio,
  splitFrames,
  splitPane,
  terminalLaunchers,
  toggleFull,
  toggleGridView,
  unknownLauncherStatuses,
  type IdMint,
  type PaneLayout,
} from './terminal-pane-tree';

function mint(): IdMint {
  let pane = 0; let terminal = 0;
  return { pane: () => `p${++pane}`, terminal: () => `split-t${++terminal}` };
}

/** A 2×2: p1 | p2 on top of p3 | p4 (split right, then down in each column). */
function twoByTwo(): PaneLayout {
  const m = mint();
  let layout = initialPaneLayout(m);
  layout = splitPane(layout, 'p1', 'right', m, 9);
  layout = splitPane(layout, 'p1', 'down', m, 9);
  layout = splitPane(layout, 'p2', 'down', m, 9);
  return layout;
}

test('the repo policy lists codex · claude · agy · eln · shell with keys 1–5 and the pane numbers', () => {
  const policy = terminalLaunchers();
  expect(policy.launchers.map((l) => [l.id, l.label, l.command, l.key])).toEqual([
    ['claude', 'Claude Code', 'claude', '1'],
    ['codex', 'Codex', 'codex', '2'],
    ['agy', 'Antigravity', 'agy', '3'],
    ['eln', 'Elanous', 'eln', '4'],
    ['shell', 'Shell', '', '5'],
  ]);
  expect(policy.panes).toEqual({ minPanePx: 120, dividerPx: 4, maxPanes: 4, storageKey: 'elanous.desktop.termPanes', runningMs: 10_000 });
});

test('the first pane asks what to run; split right/down puts a new asking pane beside/below and focuses it', () => {
  const m = mint();
  const first = initialPaneLayout(m);
  expect(first).toEqual({ root: { kind: 'pane', id: 'p1', terminalId: 'split-t1', launcher: null }, focus: 'p1', view: 'tiles', full: false });
  const right = splitPane(first, 'p1', 'right', m, 9);
  expect(right.root).toEqual({ kind: 'split', dir: 'row', ratio: 0.5,
    a: { kind: 'pane', id: 'p1', terminalId: 'split-t1', launcher: null },
    b: { kind: 'pane', id: 'p2', terminalId: 'split-t2', launcher: null } });
  expect(right.focus).toBe('p2');
  const down = splitPane(right, 'p2', 'down', m, 9);
  expect(paneLeaves(down.root).map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);
  expect(down.root.kind === 'split' && down.root.b.kind === 'split' && down.root.b.dir).toBe('column');
  expect(splitPane(down, 'nope', 'right', m, 9)).toBe(down);
});

test('a 2×2 places four panes in quarters, and the grid view is 2 columns too', () => {
  const layout = twoByTwo();
  expect(paneRects(layout)).toEqual([
    { id: 'p1', x: 0, y: 0, w: 0.5, h: 0.5 },
    { id: 'p3', x: 0, y: 0.5, w: 0.5, h: 0.5 },
    { id: 'p2', x: 0.5, y: 0, w: 0.5, h: 0.5 },
    { id: 'p4', x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
  ]);
  expect(paneRects(toggleGridView(layout))).toEqual([
    { id: 'p1', x: 0, y: 0, w: 0.5, h: 0.5 },
    { id: 'p3', x: 0.5, y: 0, w: 0.5, h: 0.5 },
    { id: 'p2', x: 0, y: 0.5, w: 0.5, h: 0.5 },
    { id: 'p4', x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
  ]);
  expect(splitFrames(layout).map((f) => [f.path, f.dir, f.x, f.y, f.w, f.h])).toEqual([
    ['', 'row', 0, 0, 1, 1],
    ['a', 'column', 0, 0, 0.5, 1],
    ['b', 'column', 0.5, 0, 0.5, 1],
  ]);
  expect(splitFrames(toggleGridView(layout))).toEqual([]);
});

test('grid columns: as square as it gets', () => {
  expect([0, 1, 2, 3, 4, 5, 6, 9, 10].map(gridColumns)).toEqual([1, 1, 2, 2, 2, 3, 3, 3, 4]);
  const m = mint();
  let layout = initialPaneLayout(m);
  for (let i = 0; i < 4; i++) layout = splitPane(layout, layout.focus, 'right', m, 9);
  const grid = paneRects(toggleGridView(layout));
  expect(grid.map((r) => [r.x, r.y, r.w])).toEqual([[0, 0, 1 / 3], [1 / 3, 0, 1 / 3], [2 / 3, 0, 1 / 3], [0, 0.5, 1 / 3], [1 / 3, 0.5, 1 / 3]]);
});

test('splitting stops at the pane limit', () => {
  const m = mint();
  let layout = initialPaneLayout(m);
  layout = splitPane(layout, 'p1', 'right', m, 2);
  expect(splitPane(layout, 'p2', 'down', m, 2)).toBe(layout);
});

test('closing a pane gives its place to the sibling and moves focus to the pane before it; the last close answers null', () => {
  const layout = twoByTwo();
  const closed = closePane({ ...layout, focus: 'p3' }, 'p3')!;
  expect(paneLeaves(closed.root).map((p) => p.id)).toEqual(['p1', 'p2', 'p4']);
  expect(closed.root.kind === 'split' && closed.root.a).toEqual({ kind: 'pane', id: 'p1', terminalId: 'split-t1', launcher: null });
  expect(closed.focus).toBe('p1');
  expect(closePane({ ...layout, focus: 'p4' }, 'p1')!.focus).toBe('p4');
  expect(closePane(layout, 'missing')).toBe(layout);
  const single = initialPaneLayout(mint());
  expect(closePane(single, 'p1')).toBeNull();
});

test('choosing a launcher sets it on that pane and focuses it; the start line is the command + Enter, none for a shell', () => {
  const layout = chooseLauncher(twoByTwo(), 'p3', 'claude');
  expect(paneLeaves(layout.root).map((p) => p.launcher)).toEqual([null, 'claude', null, null]);
  expect(layout.focus).toBe('p3');
  const policy = terminalLaunchers();
  expect(launcherStartLine(policy, 'codex')).toBe('codex\r');
  expect(launcherStartLine(policy, 'eln')).toBe('eln\r');
  expect(launcherStartLine(policy, 'shell')).toBeNull();
  expect(launcherStartLine(policy, null)).toBeNull();
  expect(launcherStartLine(policy, 'unknown')).toBeNull();
  // els of another computer: this computer's own elanous holds the terminal, when the service says where it is; else ssh as before.
  const own = [{ id: 'eln', resolvedPath: '/home/a b/bin/elanous' }] as never;
  expect(launcherStartLine(policy, 'els:me@studio', own)).toBe("'/home/a b/bin/elanous' side --on me@studio\r");
  expect(launcherStartLine(policy, 'ssh:studio', own)).toBe('ssh studio\r');
  expect(launcherStartLine(policy, 'eln', own)).toBe('eln\r');
  expect(launcherStartLine(policy, 'els:studio', [{ id: 'eln', resolvedPath: null }] as never)).toMatch(/^ssh -t studio /u);
  // A key is let in once: the line has no quote inside its own (PowerShell drops those), and it is neither kept nor offered again.
  const letIn = `ssh:me@web1#AAAA${'b'.repeat(64)}.elanous-desktop.pc.0a1b2c3d`, line = launcherStartLine(policy, letIn)!;
  expect(line).toMatch(/^ssh [^']* me@web1 '[^'"]*'\r$/u);
  expect(parseTerminalPanesCommand({ action: 'new', launcher: letIn })).toEqual({ action: 'new', launcher: letIn });
  expect(withRecentSsh(['ssh:web2'], letIn)).toEqual(['ssh:web2']);
  for (const bad of [`${letIn};id`, `ssh:me@web1#AAAA${'b'.repeat(64)}`, `els:me@web1#AAAA${'b'.repeat(64)}.x`, `ssh:-oX#AAAA${'b'.repeat(64)}.x`]) expect(launcherStartLine(policy, bad)).toBeNull();
});

test('the picker key answers only installed launchers', () => {
  const statuses = unknownLauncherStatuses(terminalLaunchers()).map((s) => (s.id === 'agy' ? { ...s, installed: false } : s));
  expect(launcherForKey(statuses, '1')).toBe('claude');
  expect(launcherForKey(statuses, '2')).toBe('codex');
  expect(launcherForKey(statuses, '3')).toBeNull();
  expect(launcherForKey(statuses, '5')).toBe('shell');
  expect(launcherForKey(statuses, 'x')).toBeNull();
});

test('focus moves to the touching neighbour in each direction, and stays at an edge', () => {
  const layout = { ...twoByTwo(), focus: 'p1' };
  expect(focusNeighbor(layout, 'right').focus).toBe('p2');
  expect(focusNeighbor(layout, 'down').focus).toBe('p3');
  expect(focusNeighbor(layout, 'left').focus).toBe('p1');
  expect(focusNeighbor(layout, 'up').focus).toBe('p1');
  expect(focusNeighbor({ ...layout, focus: 'p4' }, 'left').focus).toBe('p3');
  expect(focusNeighbor({ ...layout, focus: 'p4' }, 'up').focus).toBe('p2');
});

test('a divider drag sets the ratio at its path; both sides keep the minimum', () => {
  const layout = setSplitRatio(twoByTwo(), 'b', 0.7);
  expect(splitFrames(layout).map((f) => f.ratio)).toEqual([0.5, 0.5, 0.7]);
  expect(splitFrames(setSplitRatio(layout, '', 2)).map((f) => f.ratio)[0]).toBe(0.95);
  expect(clampPaneRatio(0.05, 1000, 120)).toBe(0.12);
  expect(clampPaneRatio(0.95, 1000, 120)).toBeCloseTo(0.88, 10);
  expect(clampPaneRatio(0.3, 1000, 120)).toBe(0.3);
  expect(clampPaneRatio(0.3, 200, 120)).toBe(0.5);
  expect(clampPaneRatio(0.3, 0, 120)).toBe(0.5);
});

test('keys: mac ⌘T/⌘D/⌘⇧D/⌘W/⌥⌘arrows/⌘⇧G · others Alt+Shift+T/=/-/W/G and Alt+arrows · plain typing never', () => {
  const k = (key: string, mods: Partial<Record<'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey', boolean>> = {}) =>
    ({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });
  expect(paneKeyAction(k('d', { metaKey: true }), true)).toEqual({ kind: 'split', direction: 'right' });
  expect(paneKeyAction(k('D', { metaKey: true, shiftKey: true }), true)).toEqual({ kind: 'split', direction: 'down' });
  expect(paneKeyAction(k('w', { metaKey: true }), true)).toEqual({ kind: 'close' });
  expect(paneKeyAction(k('t', { metaKey: true }), true)).toEqual({ kind: 'new' });
  expect(paneKeyAction(k('T', { altKey: true, shiftKey: true }), false)).toEqual({ kind: 'new' });
  expect(paneKeyAction(k('ArrowRight', { metaKey: true, altKey: true }), true)).toEqual({ kind: 'focus', direction: 'right' });
  expect(paneKeyAction(k('G', { metaKey: true, shiftKey: true }), true)).toEqual({ kind: 'grid' });
  expect(paneKeyAction(k('w', { metaKey: true, shiftKey: true }), true)).toBeNull();
  expect(paneKeyAction(k('d', { ctrlKey: true }), true)).toBeNull();
  expect(paneKeyAction(k('+', { altKey: true, shiftKey: true }), false)).toEqual({ kind: 'split', direction: 'right' });
  expect(paneKeyAction(k('_', { altKey: true, shiftKey: true }), false)).toEqual({ kind: 'split', direction: 'down' });
  expect(paneKeyAction(k('W', { altKey: true, shiftKey: true }), false)).toEqual({ kind: 'close' });
  expect(paneKeyAction(k('ArrowUp', { altKey: true }), false)).toEqual({ kind: 'focus', direction: 'up' });
  expect(paneKeyAction(k('G', { altKey: true, shiftKey: true }), false)).toEqual({ kind: 'grid' });
  expect(paneKeyAction(k('d', { ctrlKey: true, shiftKey: true }), false)).toBeNull();
  expect(paneKeyAction(k('d'), false)).toBeNull();
  expect(paneKeyAction(k('d'), true)).toBeNull();
});

test('the layout is remembered per project and a broken stored value reads as none', () => {
  const policy = terminalLaunchers();
  const map = new Map<string, string>();
  const store = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); } };
  const layout = toggleFull(toggleGridView(chooseLauncher(twoByTwo(), 'p1', 'codex')));
  savePaneLayout(store, policy, 'alpha', layout);
  expect(paneLayoutStorageKey(policy, 'alpha')).toBe('elanous.desktop.termPanes.alpha');
  expect(paneLayoutStorageKey(policy, null)).toBe('elanous.desktop.termPanes.none');
  expect(loadPaneLayout(store, policy, 'alpha')).toEqual(layout);
  expect(loadPaneLayout(store, policy, 'beta')).toBeNull();
  savePaneLayout(store, policy, 'alpha', null);
  expect(loadPaneLayout(store, policy, 'alpha')).toBeNull();
  expect(readPaneLayout('{bad')).toBeNull();
  expect(readPaneLayout('{"root":{"kind":"split","dir":"row","a":{"kind":"pane","id":"x","terminalId":"t"}}}')).toBeNull();
  expect(readPaneLayout('{"root":{"kind":"split","dir":"row","ratio":0.5,"a":{"kind":"pane","id":"x","terminalId":"t"},"b":{"kind":"pane","id":"x","terminalId":"u"}}}')).toBeNull();
  expect(readPaneLayout('{"root":{"kind":"pane","id":"x","terminalId":"t","launcher":"Codex!"},"focus":"zz","view":"other"}'))
    .toEqual({ root: { kind: 'pane', id: 'x', terminalId: 't', launcher: null }, focus: 'x', view: 'tiles', full: false });
});

test('Enter picks the last launcher while it is installed, else the first installed', () => {
  const statuses = unknownLauncherStatuses(terminalLaunchers()).map((s) => (s.id === 'agy' || s.id === 'claude' ? { ...s, installed: false } : s));
  expect(defaultLauncher(statuses, 'eln')).toBe('eln');
  expect(defaultLauncher(statuses, 'agy')).toBe('codex');
  expect(defaultLauncher(statuses, null)).toBe('codex');
  expect(defaultLauncher(unknownLauncherStatuses(terminalLaunchers()), null)).toBe('claude');
  expect(defaultLauncher([], null)).toBeNull();
});

test('sidebar rows: started panes of a project with body badge and status; ended ones counted, pickers skipped', () => {
  let layout = twoByTwo();
  for (const [id, launcher] of [['p1', 'claude'], ['p2', 'codex'], ['p3', 'shell']] as const) layout = chooseLauncher(layout, id, launcher);
  const policy = terminalLaunchers();
  const known = new Map([
    ['split-t1', { terminalId: 'split-t1', alive: true, lastOutputAt: 95_000 }],
    ['split-t2', { terminalId: 'split-t2', alive: true, lastOutputAt: 10_000 }],
    ['split-t3', { terminalId: 'split-t3', alive: false, lastOutputAt: 99_000 }],
  ]);
  expect(projectTerminalRows(layout, policy.launchers, known, 100_000, 10_000)).toEqual({
    rows: [
      { paneId: 'p1', terminalId: 'split-t1', launcher: 'claude', badge: 'claude', label: 'Claude Code', status: 'running', lastOutputAt: 95_000 },
      { paneId: 'p2', terminalId: 'split-t2', launcher: 'codex', badge: 'codex', label: 'Codex', status: 'idle', lastOutputAt: 10_000 },
    ],
    ended: 1,
  });
  expect(projectTerminalRows(layout, policy.launchers, null, 100_000, 10_000).rows.map((r) => [r.badge, r.status]))
    .toEqual([['claude', 'idle'], ['sh', 'idle'], ['codex', 'idle']]);
  expect(projectTerminalRows(null, policy.launchers, known, 0, 1)).toEqual({ rows: [], ended: 0 });
  expect(paneStatus(known, 'split-zz', 100_000, 10_000)).toBe('ended');
});

test('page commands: new · focus <pane>; anything else is ignored', () => {
  expect(parseTerminalPanesCommand({ action: 'new' })).toEqual({ action: 'new' });
  expect(parseTerminalPanesCommand({ action: 'focus', paneId: 'pane-1' })).toEqual({ action: 'focus', paneId: 'pane-1' });
  expect(parseTerminalPanesCommand({ action: 'focus' })).toBeNull();
  expect(parseTerminalPanesCommand({ action: 'focus', paneId: '../x y' })).toBeNull();
  expect(parseTerminalPanesCommand('new')).toBeNull();
});

// DESKTOP-PROJECT-SESSION-LIST — «New terminal here» on another project's row.
test('layoutWithNewPane: one new picker pane right of the focus · the limit or no layout leaves it as is', () => {
  let n = 0;
  const mint = { pane: () => `p${++n}`, terminal: () => `split-t${n}` };
  expect(layoutWithNewPane(null, mint, 4)).toBeNull();
  const one = chooseLauncher(initialPaneLayout(mint), 'p1', 'claude');
  const two = layoutWithNewPane(one, mint, 4)!;
  expect(paneLeaves(two.root).map((leaf) => leaf.launcher)).toEqual(['claude', null]);
  expect(two.focus).toBe('p2');
  let full = two;
  for (let i = 0; i < 5; i++) full = layoutWithNewPane(full, mint, 4)!;
  expect(paneLeaves(full.root)).toHaveLength(4);
  expect(layoutWithNewPane(full, mint, 4)).toEqual(full);
});

test('a cell opened for a server starts its ssh, in the list or not; another program must be installed', () => {
  expect(pickedLauncherToStart('ssh:me@web1', [])).toBe('ssh:me@web1');
  expect(pickedLauncherToStart('ssh:-oProxyCommand=x', [])).toBeNull();
  expect(pickedLauncherToStart('claude', [])).toBeNull();
});
