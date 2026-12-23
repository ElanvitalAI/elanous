// DESKTOP-CHAT-AS-CELL — the rendered cells: the chat is a cell like the terminals; moving the focus moves cells between the
// focus slot and the strip by style only — a running terminal (and the chat) is never remounted.
import { afterEach, expect, test } from 'bun:test';
import { useEffect, useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { CellArea } from './CellShell';
import { cellLayout, cellLayoutPolicy, CHAT_CELL_ID, focusCell, toggleGrid, type CellSpec, type CellState } from '@/lib/cell-layout';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer | undefined;
afterEach(async () => { if (tree) await act(async () => tree!.unmount()); tree = undefined; mounts.length = 0; });

const mounts: string[] = [];
function FakeBody({ id }: { id: string }) { useEffect(() => { mounts.push(id); }, []); return null; }

const policy = cellLayoutPolicy();
const cells: CellSpec[] = [
  { id: CHAT_CELL_ID, kind: 'chat' },
  { id: 't1', kind: 'terminal', terminalId: 'split-1', launcher: 'claude' },
  { id: 't2', kind: 'terminal', terminalId: 'split-2', launcher: 'codex' },
  { id: 't3', kind: 'terminal', terminalId: 'split-3', launcher: 'shell' },
];
const base: CellState = { cells, focus: CHAT_CELL_ID, companion: null, stripTop: [], view: 'focus', sizes: { focusRatio: null, driverRatio: null }, driving: null };

function render(state: CellState, w: number, h: number) {
  const layout = cellLayout(policy, state, w, h, { sidebar: false, windowWidth: w + 260 });
  return <CellArea cells={state.cells} focusId={state.focus} layout={layout} policy={policy} box={{ w, h }} label={(c) => c.id}
    renderBody={(c) => <FakeBody id={c.id} />} onFocus={() => {}} onClose={() => {}} />;
}
const roles = () => Object.fromEntries(tree!.root.findAll((n) => n.type === 'section').map((n) => [n.props['data-cell'], n.props['data-cell-role']]));

test('chat focus + three terminals in the strip; focusing a terminal swaps them without a remount', async () => {
  await act(async () => { tree = create(render(base, 1180, 900)); });
  expect(roles()).toEqual({ [CHAT_CELL_ID]: 'focus', t1: 'strip-mini', t2: 'strip-mini', t3: 'strip-mini' });
  expect(mounts.sort()).toEqual([CHAT_CELL_ID, 't1', 't2', 't3']);
  expect(tree!.root.findAll((n) => n.props['data-cell-scaled'] === 'true').length).toBe(3); // the strip cells, not the focus
  await act(async () => tree!.update(render(focusCell(base, 't2'), 1180, 900)));
  expect(roles()).toMatchObject({ t2: 'focus', [CHAT_CELL_ID]: 'strip-mini' });
  expect(mounts.length).toBe(4); // nothing mounted again
});

test('narrow centre: a tab bar; grid on a wide window: 2×2 — still no remount', async () => {
  await act(async () => { tree = create(render(base, 760, 700)); });
  expect(new Set(Object.values(roles()))).toEqual(new Set(['focus', 'strip-row']));
  await act(async () => tree!.update(render(toggleGrid(base), 2300, 1400)));
  expect(Object.values(roles())).toEqual(['grid', 'grid', 'grid', 'grid']);
  expect(mounts.length).toBe(4);
});

test('a ⚠ cell (Claude trust menu) heads the strip with its mark and status word', async () => {
  const waiting: CellState = { ...base, cells: base.cells.map((c) => (c.id === 't3' ? { ...c, attention: true } : c)) };
  const layout = cellLayout(policy, waiting, 1180, 900, { sidebar: false, windowWidth: 1440 });
  await act(async () => {
    tree = create(<CellArea cells={waiting.cells} focusId={waiting.focus} layout={layout} policy={policy} box={{ w: 1180, h: 900 }} label={(c) => c.id}
      renderBody={(c) => <FakeBody id={c.id} />} onFocus={() => {}} onClose={() => {}}
      status={(c) => (c.id === 't3' ? { dot: 'need', label: 'Waiting for approval', reason: 'screen: Enter to confirm · Esc to cancel' } : null)} />);
  });
  const sections = tree!.root.findAll((n) => n.type === 'section');
  const t3 = sections.find((n) => n.props['data-cell'] === 't3')!;
  const stripTops = sections.filter((n) => String(n.props['data-cell-role']).startsWith('strip')).sort((a, b) => a.props.style.top - b.props.style.top);
  expect(stripTops[0]!.props['data-cell']).toBe('t3');
  expect(t3.props['data-cell-attention']).toBe('true');
  expect(t3.findAll((n) => n.type === 'span' && n.props['data-cell-needs-you'] !== undefined).length).toBe(1);
  expect(t3.findAll((n) => n.type === 'span' && n.props['data-cell-status'] === 'need').length).toBe(1);
});

test('a click anywhere on a strip mini focuses it; a closed chat stays mounted (hidden) and comes back without a remount', async () => {
  const focused: string[] = [];
  const draw = (state: CellState, withChat: boolean) => {
    const layout = cellLayout(policy, state, 1180, 900, { sidebar: false, windowWidth: 1440 });
    const shown = withChat ? state.cells : [...state.cells, { id: CHAT_CELL_ID, kind: 'chat' as const }];
    return <CellArea cells={shown} focusId={state.focus} layout={layout} policy={policy} box={{ w: 1180, h: 900 }} label={(c) => c.id}
      renderBody={(c) => <FakeBody id={c.id} />} onFocus={(id) => focused.push(id)} onClose={() => {}} />;
  };
  await act(async () => { tree = create(draw(base, true)); });
  const mini = tree!.root.findAll((n) => n.type === 'section' && n.props['data-cell'] === 't2')[0]!;
  await act(async () => mini.props.onClick());
  expect(focused).toEqual(['t2']);
  const noChat: CellState = { ...base, cells: base.cells.filter((c) => c.id !== CHAT_CELL_ID), focus: 't1' };
  await act(async () => tree!.update(draw(noChat, false)));
  expect(roles()[CHAT_CELL_ID]).toBe('absent');
  await act(async () => tree!.update(draw(base, true)));
  expect(roles()[CHAT_CELL_ID]).toBe('focus');
  expect(mounts.filter((id) => id === CHAT_CELL_ID).length).toBe(1);
});

test('a short centre (100 px) with 8 folded cells: every one is inside the strip and a click really moves the focus to it', async () => {
  const many: CellState = { ...base, cells: [base.cells[0]!, ...Array.from({ length: 8 }, (_, i) => ({ id: `m${i}`, kind: 'terminal' as const, terminalId: `split-m${i}`, launcher: 'shell' }))] };
  // The real state path: the click goes through focusCell and the next layout is rendered from the new state.
  function Live() {
    const [state, setState] = useState(many);
    const layout = cellLayout(policy, state, 1180, 100, { sidebar: false, windowWidth: 1440 });
    return <CellArea cells={state.cells} focusId={state.focus} layout={layout} policy={policy} box={{ w: 1180, h: 100 }} label={(c) => c.id}
      renderBody={(c) => <FakeBody id={c.id} />} onFocus={(id) => setState((s) => focusCell(s, id))} onClose={() => {}} />;
  }
  await act(async () => { tree = create(<Live />); });
  const section = (id: string) => tree!.root.findAll((n) => n.type === 'section' && n.props['data-cell'] === id)[0]!;
  const strip = () => tree!.root.findAll((n) => n.type === 'section' && String(n.props['data-cell-role']).startsWith('strip'));
  expect(strip().length).toBe(8);
  for (const s of strip()) expect(s.props.style.height > 0 && s.props.style.top + s.props.style.height <= 100.001).toBe(true);
  for (const id of many.cells.slice(1).map((c) => c.id)) {
    await act(async () => section(id).props.onClick());
    expect([section(id).props['data-cell-role'], section(id).props['data-cell-focused']]).toEqual(['focus', 'true']);
    for (const s of strip()) expect(s.props.style.height > 0 && s.props.style.top + s.props.style.height <= 100.001).toBe(true);
  }
});
