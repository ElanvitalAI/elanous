// DESKTOP-CHAT-AS-CELL — the page side: the old «chat ⊕ terminal split» memory moves over to cells (same pane ids and PTYs,
// so running shells reattach), the sidebar still reads the terminal cells as panes, another project's sidebar click lands
// on that cell.
import { expect, test } from 'bun:test';
import { adoptOpenedTerminal, applyCellAttention, cellPaneStatuses, cellStatusView, mergeCellPaneStatuses, serialPoll, cellLayoutPolicy, CHAT_CELL_ID, loadCellState, paneLayoutFromCells, readCellState, writeCellState, requestOpenTerminal, saveCellState, cellStateStorageKey, takeOpenRequest, type CellKind } from './cell-layout';
import { initialPaneLayout, splitPane, chooseLauncher, type IdMint } from './terminal-pane-tree';

const policy = cellLayoutPolicy();
const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, m }; };
const mint = (k: CellKind) => (k === 'chat' ? CHAT_CELL_ID : `${k}-x`);
let t = 0;
const mintTerminal = () => `split-new-${++t}`;
function panes(): IdMint { let p = 0; let q = 0; return { pane: () => `p${++p}`, terminal: () => `split-t${++q}` }; }

test('first load moves the old split over: chat + every pane as a terminal cell, the open terminal keeps the focus', () => {
  const m = panes();
  let old = initialPaneLayout(m);
  old = chooseLauncher(old, 'p1', 'claude');
  old = splitPane(old, 'p1', 'right', m, 4);
  old = chooseLauncher(old, 'p2', 'codex');
  const s = loadCellState(memory(), policy, 'proj', { panes: old, terminalOpen: true }, mint, mintTerminal);
  expect(s.cells.map((c) => [c.id, c.kind, c.terminalId ?? null, c.launcher ?? null])).toEqual([
    [CHAT_CELL_ID, 'chat', null, null], ['p1', 'terminal', 'split-t1', 'claude'], ['p2', 'terminal', 'split-t2', 'codex'],
  ]);
  expect(s.focus).toBe('p2');
  expect(loadCellState(memory(), policy, 'proj', { panes: old, terminalOpen: false }, mint, mintTerminal).focus).toBe(CHAT_CELL_ID);
});

test('no memory at all: one chat cell', () => {
  const s = loadCellState(memory(), policy, null, { panes: null, terminalOpen: false }, mint, mintTerminal);
  expect(s.cells.map((c) => c.kind)).toEqual(['chat']);
});

test('the stored cells win over the old memory; a picker terminal gets its PTY id', () => {
  const store = memory();
  store.setItem(cellStateStorageKey(policy, 'p'), JSON.stringify({ cells: [{ id: CHAT_CELL_ID, kind: 'chat' }, { id: 'tx', kind: 'terminal', launcher: null }], focus: 'tx' }));
  const s = loadCellState(store, policy, 'p', { panes: initialPaneLayout(panes()), terminalOpen: true }, mint, mintTerminal);
  expect(s.cells.map((c) => c.id)).toEqual([CHAT_CELL_ID, 'tx']);
  expect(s.cells[1]!.terminalId).toMatch(/^split-new-/);
});

test('the sidebar reads the terminal cells as panes (focus on the focused terminal)', () => {
  const store = memory();
  const s = loadCellState(store, policy, 'p', { panes: null, terminalOpen: false }, mint, mintTerminal);
  expect(paneLayoutFromCells(s)).toBeNull();
  const withTerms = { ...s, cells: [...s.cells, { id: 'a', kind: 'terminal' as const, terminalId: 'split-a', launcher: 'eln' }, { id: 'b', kind: 'terminal' as const, terminalId: 'split-b', launcher: null }], focus: 'b' };
  const panesView = paneLayoutFromCells(withTerms)!;
  expect(panesView.focus).toBe('b');
  expect(JSON.stringify(panesView.root)).toContain('split-a');
  saveCellState(store, policy, 'p', withTerms);
  expect(loadCellState(store, policy, 'p', { panes: null, terminalOpen: false }, mint, mintTerminal).focus).toBe('b');
});

test('open request (sidebar / Overview): one shot, only desktop PTY ids, separate from the old split memory', () => {
  const store = memory();
  expect(takeOpenRequest(store, policy, 'p')).toBeNull();
  requestOpenTerminal(store, policy, 'p', 'split-a');
  expect(takeOpenRequest(store, policy, 'p')).toBe('split-a');
  expect(takeOpenRequest(store, policy, 'p')).toBeNull();
  requestOpenTerminal(store, policy, 'p', '../etc');
  expect(takeOpenRequest(store, policy, 'p')).toBeNull();
  // A project never stored: the old split moves over with its own focus, then the request focuses the asked PTY.
  const m = (() => { let p = 0; let q = 0; return { pane: () => `p${++p}`, terminal: () => `split-t${++q}` }; })();
  let old = chooseLauncher(initialPaneLayout(m), 'p1', 'claude');
  old = chooseLauncher(splitPane(old, 'p1', 'right', m, 4), 'p2', 'codex');
  const migrated = loadCellState(memory(), policy, 'q', { panes: { ...old, focus: 'p2' }, terminalOpen: true }, mint, mintTerminal);
  expect(migrated.focus).toBe('p2');
  expect(adoptOpenedTerminal(migrated, 'split-t1', policy, mint).focus).toBe('p1');
});

test('the Overview opens a running pane: its cell takes the focus, or a shell cell adopts it (nothing typed)', () => {
  const s = loadCellState(memory(), policy, 'p', { panes: null, terminalOpen: false }, mint, mintTerminal);
  const adopted = adoptOpenedTerminal(s, 'split-run', policy, (k) => `${k}-a`);
  expect(adopted.cells.at(-1)).toEqual({ id: 'terminal-a', kind: 'terminal', terminalId: 'split-run', launcher: 'shell' });
  expect(adopted.focus).toBe('terminal-a');
  const again = adoptOpenedTerminal({ ...adopted, focus: CHAT_CELL_ID }, 'split-run', policy, (k) => `${k}-b`);
  expect([again.cells.length, again.focus]).toEqual([adopted.cells.length, 'terminal-a']);
});

test('STATUS-VOCAB: a pane waiting for the person marks its cell ⚠; running clears it; an unlisted pane keeps its mark', () => {
  const s0 = { ...loadCellState(memory(), policy, 'p', { panes: null, terminalOpen: false }, mint, mintTerminal) };
  const s = { ...s0, cells: [...s0.cells, { id: 'c', kind: 'terminal' as const, terminalId: 'split-c', launcher: 'claude' }, { id: 'e', kind: 'terminal' as const, terminalId: 'split-e', launcher: 'eln' }] };
  const read = cellPaneStatuses([
    { terminalId: 'split-c', state: 'needs-approval', reason: 'screen: Enter to confirm · Esc to cancel' },
    { terminalId: 'split-e', state: 'needs-reply', reason: 'screen: Choice [2]:' },
    { terminalId: 'split-x', state: 'bogus' },
  ]);
  expect([...read.keys()]).toEqual(['split-c', 'split-e']);
  const marked = applyCellAttention(s, read);
  expect(marked.cells.filter((c) => c.attention).map((c) => c.id)).toEqual(['c', 'e']);
  expect(applyCellAttention(marked, read)).toBe(marked); // no change → same object
  const cleared = applyCellAttention(marked, cellPaneStatuses([{ terminalId: 'split-c', state: 'running', reason: '' }]));
  expect(cleared.cells.filter((c) => c.attention).map((c) => c.id)).toEqual(['e']);
  expect(cellStatusView(read.get('split-c'))).toEqual({ dot: 'need', label: 'Waiting for approval', reason: 'screen: Enter to confirm · Esc to cancel' });
  expect(cellStatusView(undefined)).toBeNull();
});

test('status reads: one at a time — a slow older answer never lands after a newer one; unlisted panes keep their word', async () => {
  const applied: string[] = [];
  const resolvers: Array<(v: string) => void> = [];
  const tick = serialPoll(() => new Promise<string>((r) => resolvers.push(r)), (v) => applied.push(v), () => {});
  const first = tick();
  const second = tick(); // skipped: the first read is still out
  expect(resolvers.length).toBe(1);
  resolvers[0]!('needs-approval');
  await first; await second;
  const third = tick();
  resolvers[1]!('running');
  await third;
  expect(applied).toEqual(['needs-approval', 'running']);

  const a = cellPaneStatuses([{ terminalId: 'split-a', state: 'needs-reply', reason: 'screen: Choice [2]:' }, { terminalId: 'split-b', state: 'running', reason: '' }]);
  const partial = mergeCellPaneStatuses(a, cellPaneStatuses([{ terminalId: 'split-b', state: 'idle', reason: '' }]));
  expect(partial.get('split-a')).toEqual({ state: 'needs-reply', reason: 'screen: Choice [2]:' });
  expect(partial.get('split-b')?.state).toBe('idle');
  expect(mergeCellPaneStatuses(partial, cellPaneStatuses([{ terminalId: 'split-b', state: 'idle', reason: '' }]))).toBe(partial);
});

test('a tile that joined a terminal of a team still knows it after a restart; the others do not', () => {
  const s0 = readCellState(null, policy, (kind) => kind);
  const back = readCellState(writeCellState({ ...s0, cells: [...s0.cells, { id: 'm', kind: 'terminal' as const, terminalId: 'split-m', launcher: 'codex', joined: true }, { id: 'n', kind: 'terminal' as const, terminalId: 'split-n', launcher: 'codex', joined: false }] }), policy, (kind) => kind);
  expect(back.cells.filter((one) => one.kind === 'terminal').map((one) => one.joined)).toEqual([true, undefined]);
});
