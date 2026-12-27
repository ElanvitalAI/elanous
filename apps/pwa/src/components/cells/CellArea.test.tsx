// DESKTOP-CHAT-AS-CELL — the rendered cells: the chat is a cell like the terminals; moving the focus moves cells between the
// focus slot and the strip by style only — a running terminal (and the chat) is never remounted.
import { afterEach, expect, test } from 'bun:test';
import { useEffect, useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { CellArea } from './CellShell';
import { paneStateFromEvent } from '../../../../../src/maturity/desktop-overview';
import { cellLayout, cellLayoutPolicy, cellStatusView, CHAT_CELL_ID, focusCell, toggleGrid, type CellSpec, type CellState } from '@/lib/cell-layout';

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

test('a state and the reason we wrote read Korean in a Korean app; a line read from the pane stays as it is', async () => {
  const before = globalThis.navigator;
  Object.assign(globalThis, { navigator: { userAgent: 'Mozilla/5.0 Electron/45.6.1', language: 'ko-KR' } });
  try {
    const reasons: Record<string, string> = { t1: paneStateFromEvent({ state: 'waiting-input', code: 'WAITING_APPROVAL', at: 0 })!.reason, t2: 'Do you want to proceed?' };
    const layout = cellLayout(policy, base, 1180, 900, { sidebar: false, windowWidth: 1440 });
    await act(async () => { tree = create(<CellArea cells={cells} focusId={base.focus} layout={layout} policy={policy} box={{ w: 1180, h: 900 }} label={(c) => c.id}
      renderBody={() => null} onFocus={() => {}} onClose={() => {}} status={(c) => (reasons[c.id] ? cellStatusView({ state: 'needs-approval', reason: reasons[c.id]! }) : null)} />); });
    expect(tree!.root.findAll((n) => n.props['data-cell-status'] === 'need').map((n) => n.props.title)).toEqual(['승인 기다림 · 승인을 기다리는 중', '승인 기다림 · Do you want to proceed?']);
  } finally { Object.assign(globalThis, { navigator: before }); }
});

test('every cell shows its close button, small previews too, and a right-click on the header offers split and close', async () => {
  const closed: string[] = []; const splits: string[] = [];
  const layout = cellLayout(policy, base, 1180, 900, { sidebar: false, windowWidth: 1440 });
  const listeners = globalThis as { window?: unknown };
  const before = listeners.window;
  listeners.window = { innerWidth: 1440, addEventListener() {}, removeEventListener() {} };
  try {
    await act(async () => {
      tree = create(<CellArea cells={base.cells} focusId={base.focus} layout={layout} policy={policy} box={{ w: 1180, h: 900 }} label={(c) => c.id}
        renderBody={(c) => <FakeBody id={c.id} />} onFocus={() => {}} onClose={(id) => { closed.push(id); }} onSplit={(direction, id) => { splits.push(`${id}:${direction}`); }} />);
    });
    const buttons = tree!.root.findAll((n) => n.type === 'button' && n.props['aria-label'] === 'Close cell');
    expect(buttons).toHaveLength(base.cells.length);
    expect(buttons.some((n) => String(n.props.className).includes('opacity-0'))).toBe(false);
    const header = tree!.root.findAll((n) => n.type === 'section' && n.props['data-cell'] === 't2')[0]!.find((n) => n.type === 'div' && !!n.props.onContextMenu);
    const open = async () => { await act(async () => header.props.onContextMenu({ preventDefault() {}, clientX: 900, clientY: 40 })); };
    const item = (at: number) => tree!.root.findAll((n) => n.type === 'button' && n.props.role === 'menuitem')[at]!;
    await open();
    expect(tree!.root.findAll((n) => n.type === 'button' && n.props.role === 'menuitem')).toHaveLength(3);
    await act(async () => item(1).props.onClick());
    await open();
    await act(async () => item(2).props.onClick());
    expect([splits, closed]).toEqual([['t2:down'], ['t2']]);
    expect(tree!.root.findAll((n) => n.props.role === 'menu')).toHaveLength(0);
  } finally { if (tree) await act(async () => tree!.unmount()); tree = undefined; listeners.window = before; }
});
