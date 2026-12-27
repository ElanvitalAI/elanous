// ELS-RIGHTCLICK-SPLIT (대표 12-03 17:5x · herdr) — the attach app end to end with a fake server: right-click → menu, Esc closes,
// «Split right» makes a shell in the reserved split workspace beside the tab, a drag on the divider resizes both PTYs, a double
// click equalizes, the layout survives a restart, and a pane that takes its own mouse keeps its right-click.
// Expectations are literals (cells and sizes worked out by hand: 160×24 terminal, side list 28 + border → pane area 131×22).
import { expect, test } from 'bun:test';
import type { AttachFrame, AttachHandlers, Attached } from './attach-client.js';
import { createAttachApp } from './attach-app.js';
import type { ElsRequest } from './server.js';
import type { ElsResult } from './core.js';

const plain = (text: string): string => text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
const POLICY = { minCols: 20, minRows: 4, dividerGrab: 1, doubleClickMs: 400, menuCols: 30 };   // 출처: #42249 — hand-computed literal / graphs/policies/els-pane-split.yaml
const settle = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
const press = (button: number, x: number, y: number): string => `\u001b[<${button};${x};${y}M`;
const release = (button: number, x: number, y: number): string => `\u001b[<${button};${x};${y}m`;

function harness(memory: Record<string, unknown> = {}, split: readonly string[] = []) {
  const panes = [{ address: 'w1/t1/p1', workspace: 'name-w1', pane: 'p1', title: 'shell', state: 'idle', cwd: '/tmp', tab: 't1' }];
  for (const pane of split) panes.push({ address: `ws/t/${pane}`, workspace: 'els-split', pane, title: 'split', state: 'idle', cwd: '/tmp', tab: `t-${pane}` });
  const requests: ElsRequest[] = [];
  const writes: string[] = [];
  const sizes: string[] = [];                                     // «pane cols×rows» for every attach and resize, in order
  const typed: { pane: string; bytes: string }[] = [];
  const handlers = new Map<string, AttachHandlers>();
  let saved: Record<string, unknown> = memory;
  let made = 0;
  const app = createAttachApp({
    request: async (request): Promise<ElsResult> => {
      requests.push(request);
      if (request.op === 'ls') return { exitCode: 0, message: JSON.stringify({ workspaces: [], tabs: [], panes }) };
      if (request.op === 'new') {
        made++;
        const pane = `ps${made}`;
        panes.push({ address: `ws/t/${pane}`, workspace: 'els-split', pane, title: 'split', state: 'idle', cwd: '/tmp', tab: `t-${pane}` });
        return { exitCode: 0, message: JSON.stringify({ pane }) };
      }
      return { exitCode: 0, message: '' };
    },
    attach: (pane, size, h): Attached => {
      handlers.set(pane, h);
      sizes.push(`${pane} ${size.cols}×${size.rows}`);
      return { input: (bytes) => { typed.push({ pane, bytes }); }, resize: (cols, rows) => { sizes.push(`${pane} ${cols}×${rows}`); }, scroll: () => {}, detach: () => {} };
    },
    write: (text) => { writes.push(text); },
    size: () => ({ cols: 160, rows: 24 }),
    cwd: '/tmp',
    env: {},
    setInterval: () => 0,
    clearInterval: () => {},
    pollMs: 60_000,
    chatCommand: ['elanous'],
    memory: { load: () => saved, save: (state) => { saved = state as Record<string, unknown>; } },
    splitPolicy: POLICY,
  });
  return { app, requests, sizes, typed, handlers, saved: () => saved, screen: () => plain(writes.at(-1) ?? '') };
}

test('keyboard shortcuts split right and down and attach each shell', async () => {
  const h = harness();
  await h.app.start('p1');
  h.app.key('\u0002%');
  await settle(20);
  expect(h.requests.filter((one) => one.op === 'new')).toHaveLength(1);
  expect(h.sizes.slice(-2)).toEqual(['ps1 65×22', 'p1 65×22']);
  h.app.key('\u0002"');
  await settle(20);
  expect(h.requests.filter((one) => one.op === 'new')).toHaveLength(2);
  expect(h.sizes).toContain('ps2 65×10');
});

test('right-click on the pane opens the split menu; Esc closes it without touching the pane', async () => {
  const h = harness();
  await h.app.start('p1');
  h.app.key(press(2, 50, 10));
  h.app.key(release(2, 50, 10));
  expect(h.screen()).toContain('Split right (vertical)');
  expect(h.screen()).toContain('Split down (horizontal)');
  expect(h.screen()).toContain('Close pane');
  expect(h.screen()).toContain('Rename tab');
  h.app.key('\u001b');
  await settle(80);                                               // a bare Esc is held briefly (it may start a sequence)
  expect(h.screen()).not.toContain('Split right (vertical)');
  expect(h.typed).toEqual([]);                                    // neither the clicks nor the Esc reached the shell
});

test('«Split right» makes a shell in the split workspace beside the tab; both PTYs get half; the layout is remembered', async () => {
  const h = harness();
  await h.app.start('p1');
  expect(h.sizes).toEqual(['p1 131×22']);
  h.app.key(press(2, 50, 10));
  h.app.key(release(2, 50, 10));
  h.app.key(press(0, 52, 11));                                    // the first row: «Split right (vertical)»
  h.app.key(release(0, 52, 11));
  await settle(20);
  const made = h.requests.filter((one) => one.op === 'new') as (ElsRequest & { ws?: string })[];
  expect(made.map((one) => one.ws)).toEqual(['els-split']);
  // 131 cells = 65 | divider | 65.
  expect(h.sizes).toContain('p1 65×22');
  expect(h.sizes).toContain('ps1 65×22');
  expect(h.screen().split('\r\n')[5]!.slice(29 + 65, 29 + 66)).toBe('│');
  expect((h.saved().splits as Record<string, unknown>)?.p1).toEqual({ kind: 'split', id: 's1', direction: 'horizontal', ratios: [0.5, 0.5],
    children: [{ kind: 'pane', id: 'p1', paneId: 'p1' }, { kind: 'pane', id: 'ps1', paneId: 'ps1' }] });
  // The new pane has the keys: typing goes to the split shell, a click on the tab pane takes them back.
  h.app.key('ls');
  expect(h.typed.at(-1)).toEqual({ pane: 'ps1', bytes: 'ls' });
  h.app.key(press(0, 40, 10)); h.app.key(release(0, 40, 10));
  h.app.key('pwd');
  expect(h.typed.at(-1)).toEqual({ pane: 'p1', bytes: 'pwd' });
});

test('drag the divider: both PTYs resize live, each keeps its minimum; a double click equalizes; the ratio is remembered', async () => {
  const h = harness();
  await h.app.start('p1');
  h.app.key(press(2, 50, 10)); h.app.key(release(2, 50, 10));
  h.app.key(press(0, 52, 11)); h.app.key(release(0, 52, 11));
  await settle(20);
  // The divider is screen column 95 (1-based): 29 (side list + border) + 65 + 1.
  h.app.key(press(0, 95, 10));
  h.app.key(press(32, 81, 10));                                   // drag to column 81 → the tab pane gets 51 cells
  expect(h.sizes.slice(-2)).toEqual(['p1 51×22', 'ps1 79×22']);
  h.app.key(press(32, 31, 10));                                   // far left → clamped at min_cols 20
  expect(h.sizes.slice(-2)).toEqual(['p1 20×22', 'ps1 110×22']);
  h.app.key(release(0, 31, 10));
  const tree = (h.saved().splits as Record<string, { ratios: number[] }>).p1!;
  expect(tree.ratios.map((r) => Math.round(r * 130))).toEqual([20, 110]);
  // Double click on the divider (now at column 29 + 20 + 1 = 50): equal halves again.
  h.app.key(press(0, 50, 12)); h.app.key(release(0, 50, 12));
  h.app.key(press(0, 50, 12)); h.app.key(release(0, 50, 12));
  expect(h.sizes.slice(-2)).toEqual(['p1 65×22', 'ps1 65×22']);
});

test('a restart shows the remembered split: the split shell is reattached at its size', async () => {
  const memory = { splits: { p1: { kind: 'split', id: 's1', direction: 'vertical', ratios: [0.25, 0.75],
    children: [{ kind: 'pane', id: 'p1', paneId: 'p1' }, { kind: 'pane', id: 'ps9', paneId: 'ps9' }] } } };
  const h = harness(memory, ['ps9']);
  await h.app.start('p1');
  await settle(20);
  // 22 rows = 21 cells + divider: 5 (0.25 × 21 = 5.25) | 16.
  expect(h.sizes).toContain('ps9 131×16');
  expect(h.sizes.filter((one) => one.startsWith('p1 ')).at(-1)).toBe('p1 131×5');
  expect(h.screen()).not.toContain('ps9');                        // the split shell is not a tab
});

test('a split shell that is gone leaves the layout; «Close pane» on a split shell closes it', async () => {
  const memory = { splits: { p1: { kind: 'split', id: 's1', direction: 'horizontal', ratios: [0.5, 0.5],
    children: [{ kind: 'pane', id: 'p1', paneId: 'p1' }, { kind: 'pane', id: 'ps9', paneId: 'ps9' }] } } };
  const gone = harness(memory, []);
  await gone.app.start('p1');
  await settle(20);
  expect(gone.sizes.at(-1)).toBe('p1 131×22');
  expect(gone.saved().splits).toBeUndefined();

  const h = harness(memory, ['ps9']);
  await h.app.start('p1');
  await settle(20);
  h.app.key(press(2, 120, 10)); h.app.key(release(2, 120, 10));   // right-click in the split shell
  expect(h.screen()).not.toContain('Rename tab');                 // a split shell has no name of its own
  h.app.key('jj\r');                                            // one read «j j Enter» = ↓ ↓ Enter = «Close pane»
  await settle(20);
  expect(h.requests.filter((one) => one.op === 'close') as unknown[]).toEqual([{ op: 'close', pane: 'ps9', confirmed: true }]);
  expect(h.sizes.at(-1)).toBe('p1 131×22');
});

test('a pane that tracks its own mouse keeps its right-click (vim with mouse on)', async () => {
  const h = harness();
  await h.app.start('p1');
  const frame: AttachFrame = { pane: 'p1', seq: 1, cols: 131, rows: 22, screen: '[screen 131x22]\nvim', back: 0, wheelRoute: 'mouse-sgr' };
  h.handlers.get('p1')!.onFrame(frame);
  h.app.key(press(2, 50, 10));
  expect(h.screen()).not.toContain('Split right (vertical)');
  expect(h.typed.at(-1)).toEqual({ pane: 'p1', bytes: press(2, 21, 9) });   // ELS-DRAG-SELECT-OFFSET: at pane cells (x 50 − 29 · y 10 − 1)
});

test('a pane too short for another «Split down» greys it out: ↓ skips it', async () => {
  const h = harness();
  await h.app.start('p1');
  h.app.key(press(2, 50, 10)); h.app.key(release(2, 50, 10));
  h.app.key(press(0, 52, 12)); h.app.key(release(0, 52, 12));    // «Split down»: 22 rows = 21 cells + divider → 11 | 10
  await settle(20);
  expect(h.sizes.slice(-2)).toEqual(['ps1 131×10', 'p1 131×11']);
  h.app.key(press(2, 60, 20)); h.app.key(release(2, 60, 20));   // in ps1 (screen rows 14…23)
  h.app.key('\u001b[B'); h.app.key('\r');                        // ↓ Enter = «Split down»: a sibling sharing ps1's half
  await settle(20);
  // 22 rows = 20 cells + 2 dividers, ratios ½ · ¼ · ¼ → 10 | 5 | 5.
  expect(h.sizes.slice(-3)).toEqual(['ps1 131×5', 'ps2 131×5', 'p1 131×10']);
  h.app.key(press(2, 60, 22)); h.app.key(release(2, 60, 22));   // in ps2 (5 rows: another split down needs 4 + 1 + 4)
  h.app.key('\u001b[B'); h.app.key('\r');                        // ↓ skips the greyed «Split down» → «Close pane»
  await settle(20);
  expect(h.requests.filter((one) => one.op === 'new')).toHaveLength(2);
  expect(h.requests.filter((one) => one.op === 'close') as unknown[]).toEqual([{ op: 'close', pane: 'ps2', confirmed: true }]);
});
