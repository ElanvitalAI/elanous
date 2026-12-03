// ELS-LAYOUT-MODES (대표 12-03 18:3x «각 모드마다 동작을 깨지 않도록 · 모드별 complex 조합 정책») — the mode matrix. It walks EVERY row
// of graphs/policies/els-layout-modes.yaml and, for each, every combination of: side tab (closed · shell · files) × split
// (none · one «Split right» shell) × input (mouse right-click · keyboard ctrl+b T), driving the real attach app with a fake
// server. What each row must do is written HERE as literals (rule 11: independent of the table and the code) — a row in the
// pack with no literal below fails, so a new combination cannot ship untested.
import { expect, test } from 'bun:test';
import type { AttachFrame, AttachHandlers, Attached } from './attach-client.js';
import { createAttachApp } from './attach-app.js';
import type { ElsRequest } from './server.js';
import type { ElsResult } from './core.js';
import { emptyStack, openLayer, type OverlayStack } from './overlay-stack.js';
import { loadLayoutModes, parseLayoutModes, resolveLayoutModes } from './layout-modes.js';

const plain = (text: string): string => text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
const settle = (ms = 15) => new Promise((resolve) => setTimeout(resolve, ms));
const press = (button: number, x: number, y: number): string => `\u001b[<${button};${x};${y}M`;
const release = (button: number, x: number, y: number): string => `\u001b[<${button};${x};${y}m`;
// 출처: #42249 — hand-set literals (graphs/policies/els-pane-split.yaml shipped values)
const SPLIT_POLICY = { minCols: 20, minRows: 4, dividerGrab: 1, doubleClickMs: 400, menuCols: 30 };

type Row = 'tile' | 'popup-focused' | 'pane-mouse' | 'narrow' | 'tab';
/** What a right-click on the tab's pane does in each declared row, and whether ctrl+b T shows the side shell. */
const EXPECT: Record<Row, { readonly rightClick: 'menu' | 'pane' | 'none'; readonly sideKey: 'opens' | 'refused' | 'tile'; readonly splitGreyNote?: string }> = {
  tab: { rightClick: 'menu', sideKey: 'opens' },
  'pane-mouse': { rightClick: 'pane', sideKey: 'opens' },
  'popup-focused': { rightClick: 'none', sideKey: 'opens' },
  narrow: { rightClick: 'menu', sideKey: 'refused', splitGreyNote: 'Widen the terminal to split or open the side tab' },
  tile: { rightClick: 'none', sideKey: 'tile' },
};

function harness(row: Row, split: boolean) {
  const cols = row === 'narrow' ? 70 : 200;
  const panes: Record<string, unknown>[] = [{ address: 'w1/t1/p1', workspace: 'name-w1', pane: 'p1', title: 'shell', state: 'idle', cwd: '/tmp', tab: 't1' }];
  if (split) panes.push({ address: 'ws/t/ps9', workspace: 'els-split', pane: 'ps9', title: 'split', state: 'idle', cwd: '/tmp', tab: 't-ps9' });
  const requests: ElsRequest[] = [];
  const writes: string[] = [];
  const typed: { pane: string; bytes: string }[] = [];
  const attached: string[] = [];
  const logs: { event: string; data: Record<string, unknown> }[] = [];
  const handlers = new Map<string, AttachHandlers>();
  let made = 0;
  const memory = split ? { splits: { p1: { kind: 'split', id: 's1', direction: 'horizontal', ratios: [0.5, 0.5],
    children: [{ kind: 'pane', id: 'p1', paneId: 'p1' }, { kind: 'pane', id: 'ps9', paneId: 'ps9' }] } } } : {};
  const popup = row === 'popup-focused'
    ? openLayer(emptyStack(), { kind: 'memo', band: 'float', focus: 'owns', rect: { anchor: 'tr', w: 20, h: 5 } }).stack : undefined;
  const app = createAttachApp({
    request: async (request): Promise<ElsResult> => {
      requests.push(request);
      if (request.op === 'ls') return { exitCode: 0, message: JSON.stringify({ workspaces: [], tabs: [], panes }) };
      if (request.op === 'new') {
        made++;
        const ws = (request as { ws?: string }).ws ?? 'name-w1';
        const pane = `pn${made}`;
        panes.push({ address: `x/t/${pane}`, workspace: ws, pane, title: ws === 'els-side' ? 'side shell' : 'split', state: 'idle', cwd: '/tmp', tab: `t-${pane}` });
        return { exitCode: 0, message: JSON.stringify({ pane }) };
      }
      return { exitCode: 0, message: '' };
    },
    attach: (pane, _size, h): Attached => {
      handlers.set(pane, h);
      attached.push(pane);
      return { input: (bytes) => { typed.push({ pane, bytes }); }, resize: () => {}, scroll: () => {}, detach: () => {} };
    },
    write: (text) => { writes.push(text); },
    size: () => ({ cols, rows: 30 }),
    cwd: '/tmp',
    env: {},
    setInterval: () => 0,
    clearInterval: () => {},
    pollMs: 60_000,
    chatCommand: ['elanous'],
    memory: { load: () => memory, save: () => {} },
    splitPolicy: SPLIT_POLICY,
    log: (event, data) => { logs.push({ event, data }); },
    ...(popup ? { overlays: { watch: (on: (stack: OverlayStack) => void) => { on(popup); return { close: () => {} }; } } } : {}),
  });
  return { app, requests, typed, attached, logs, handlers, screen: () => plain(writes.at(-1) ?? '') };
}

async function enter(h: ReturnType<typeof harness>, row: Row, side: 'closed' | 'shell' | 'files'): Promise<void> {
  await h.app.start('p1');
  await settle();
  // Open, then the keys back to the tab (ctrl+b Tab) — except under a focused popup, where ctrl+b Tab would move the keys off
  // the popup itself (that row is «the popup has the keys»).
  const back = row === 'popup-focused' ? '' : '\u0002\t';
  if (side === 'shell') { h.app.key('\u0002T'); await settle(30); if (back) h.app.key(back); }
  if (side === 'files') { h.app.key('\u0002F'); await settle(30); if (back) h.app.key(back); }
  if (row === 'pane-mouse') h.handlers.get('p1')!.onFrame({ pane: 'p1', seq: 9, cols: 80, rows: 20, screen: '[screen 80x20]\nvim', back: 0, wheelRoute: 'mouse-sgr' } as AttachFrame);
  if (row === 'tile') { h.app.key('\u0002t'); await settle(); }
  await settle();
}

const table = loadLayoutModes();

test('every row of the shipped table has a literal expectation here (and nothing extra)', () => {
  expect(table.rows.map((row) => row.id).sort()).toEqual(['narrow', 'pane-mouse', 'popup-focused', 'tab', 'tile']);
});

for (const declared of table.rows) {
  const row = declared.id as Row;
  for (const side of ['closed', 'shell', 'files'] as const) {
    for (const split of [false, true]) {
      if (row === 'narrow' && side !== 'closed') continue;       // a narrow terminal cannot show the side tab at all
      test(`${row} · side ${side} · ${split ? 'split' : 'no split'} · mouse right-click`, async () => {
        const h = harness(row, split);
        await enter(h, row, side);
        const before = h.typed.length;
        h.app.key(press(2, 40, 12)); h.app.key(release(2, 40, 12));   // on the tab's own pane (left half)
        await settle();
        const shown = h.screen().includes('Split down (horizontal)');
        const expected = EXPECT[row];
        expect(shown).toBe(expected.rightClick === 'menu');
        if (expected.rightClick === 'pane') expect(h.typed.slice(before).map((one) => one.pane)).toEqual(['p1', 'p1']);
        if (expected.rightClick === 'menu') {
          expect(h.screen()).toContain('Side tab: shell');        // the side tab is offered by name — never «Split right»
          expect(h.logs.filter((one) => one.event === 'els.pane-menu').at(-1)?.data).toMatchObject({ action: 'open', source: 'mouse', row });
          if (expected.splitGreyNote) expect(h.screen()).toContain(expected.splitGreyNote);
          h.app.key('\u001b'); await settle(60);
          expect(h.screen()).not.toContain('Split down (horizontal)');
        }
        if (split && row !== 'tile') expect(h.attached).toContain('ps9');   // the split shell is live beside the tab
      });
      test(`${row} · side ${side} · ${split ? 'split' : 'no split'} · keyboard ctrl+b T`, async () => {
        const h = harness(row, split);
        await enter(h, row, side);
        const sideShellsBefore = h.requests.filter((one) => one.op === 'new' && (one as { ws?: string }).ws === 'els-side').length;
        h.app.key('\u0002T');
        await settle(40);
        const expected = EXPECT[row].sideKey;
        if (expected === 'opens') {
          expect(h.screen()).toContain('⌨ Shell');
          // First open attaches the shell at once — exactly one side shell made over the whole test, never a second.
          const made = h.requests.filter((one) => one.op === 'new' && (one as { ws?: string }).ws === 'els-side').length;
          expect(made).toBe(side === 'shell' ? sideShellsBefore : sideShellsBefore + 1);
          expect(made).toBe(1);
          expect(h.attached.filter((pane) => pane.startsWith('pn')).length).toBeGreaterThanOrEqual(1);
          expect(h.logs.filter((one) => one.event === 'els.side-tab').at(-1)?.data).toMatchObject({ action: 'open', view: 'shell', source: 'key' });
          if (split) expect(h.screen()).toContain('│');           // the split divider is still drawn beside the side tab
        }
        if (expected === 'refused') expect(h.screen()).toContain('Side panel needs');
        if (expected === 'tile') expect(h.screen()).not.toContain('Split down (horizontal)');
      });
    }
  }
}

test('the resolver: first matching row wins; a table with no row for a state is refused', () => {
  const base = { view: 'tab', popup_focused: false, pane_mouse: false, on_split_shell: false, narrow: false } as const;
  expect(resolveLayoutModes(table, base).row).toBe('tab');
  expect(resolveLayoutModes(table, { ...base, pane_mouse: true }).row).toBe('pane-mouse');
  expect(resolveLayoutModes(table, { ...base, pane_mouse: true, on_split_shell: true }).row).toBe('tab');   // a split shell is a plain shell
  expect(resolveLayoutModes(table, { ...base, popup_focused: true, pane_mouse: true }).row).toBe('popup-focused');
  expect(resolveLayoutModes(table, { ...base, view: 'tile', narrow: true }).row).toBe('tile');
  expect(resolveLayoutModes(table, { ...base, narrow: true })).toEqual({ row: 'narrow', rightClick: 'menu',
    split: { enabled: false, reason: 'Widen the terminal to split or open the side tab' }, side: { enabled: false, reason: 'Widen the terminal to split or open the side tab' } });
  const partial = parseLayoutModes('version: 1\nrows:\n  - { id: only-tile, when: { view: tile }, right_click: none, split: off, side: on, reason: x }\n');
  expect(() => resolveLayoutModes(partial, base)).toThrow('no row matches');
  expect(() => parseLayoutModes('version: 1\nrows:\n  - { id: a, when: { colour: red }, right_click: menu, split: on, side: on }\n')).toThrow('not a state key');
  expect(() => parseLayoutModes('version: 1\nrows:\n  - { id: a, when: {}, right_click: menu, split: off, side: on }\n')).toThrow('reason is required');
});
