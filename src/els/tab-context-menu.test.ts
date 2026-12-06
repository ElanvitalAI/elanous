// ELS-TAB-CONTEXT-MENU (대표 12-06 15:4x «els 탭에서 오른쪽 마우스로 메뉴가 나오게 — Close») — sim scenes, the attach app end to end
// with a fake els server: a right press on a tab (the top tab row or a side-list row) opens the tab menu; Close sends the same
// close request ctrl+b x's «y» sends and the tab is gone; the OP tab asks once first; an exited tab closes too; Esc or a click
// outside closes the menu; Rename / Move go through ctrl+b , / ctrl+b m on that tab. The screen is read through a headless
// xterm so the cells under the pointer are the ones drawn (no hand-computed tab offsets).
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { Terminal } from '@xterm/headless';
import type { AttachHandlers, Attached } from './attach-client.js';
import { createAttachApp, isGuardedTab } from './attach-app.js';
import { interpretMouse } from './attach-mouse.js';
import { tabMenuItems } from './pane-menu.js';
import type { ElsRequest } from './server.js';
import type { ElsResult } from './core.js';

const AMBIENT = ['TERM', 'ELS_ASCII', 'ELS_NO_EMOJI'] as const;
const saved = new Map<string, string | undefined>();
beforeAll(() => { for (const key of AMBIENT) saved.set(key, process.env[key]); process.env.TERM = 'xterm-256color'; delete process.env.ELS_ASCII; delete process.env.ELS_NO_EMOJI; });
afterAll(() => { for (const [key, value] of saved) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });

const COLS = 160, ROWS = 24;
const press = (button: number, x: number, y: number): string => `\u001b[<${button};${x};${y}M`;
const release = (button: number, x: number, y: number): string => `\u001b[<${button};${x};${y}m`;
const settle = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));
type Pane = { address: string; workspace: string; pane: string; title: string; state: string; tab: string; seat?: string; master?: boolean; exitCode?: number };
const pane = (ws: string, id: string, title: string, state: string, extra: Partial<Pane> = {}): Pane => ({ address: `${ws}/t-${id}/${id}`, workspace: `name-${ws}`, pane: id, title, state, tab: `t-${id}`, ...extra });

function harness(initial: Pane[]) {
  let panes = [...initial];
  const requests: ElsRequest[] = [];
  const typed: { pane: string; bytes: string }[] = [];
  const writes: string[] = [];
  const app = createAttachApp({
    request: async (request): Promise<ElsResult> => {
      requests.push(request);
      if (request.op === 'ls') return { exitCode: 0, message: JSON.stringify({ workspaces: [], tabs: [], panes }) };
      if (request.op === 'close') { panes = panes.filter((one) => one.pane !== request.pane); return { exitCode: 0, message: 'closed' }; }
      return { exitCode: 0, message: '' };
    },
    attach: (id, _size, _h: AttachHandlers): Attached => ({ input: (bytes) => { typed.push({ pane: id, bytes }); }, resize: () => {}, scroll: () => {}, detach: () => {} }),
    write: (text) => { writes.push(text); },
    size: () => ({ cols: COLS, rows: ROWS }),
    cwd: '/tmp',
    env: { SHELL: '/bin/zsh' },
    setInterval: () => 0,
    clearInterval: () => {},
    pollMs: 60_000,
    chatCommand: ['elanous'],
    memory: { load: () => ({}), save: () => {} },
    splitPolicy: { minCols: 20, minRows: 4, dividerGrab: 1, doubleClickMs: 400, menuCols: 30 },
  });
  /** The screen as a terminal shows it now (every write replayed into a headless xterm). */
  const screen = async (): Promise<string[]> => {
    const term = new Terminal({ cols: COLS, rows: ROWS, allowProposedApi: true });
    await new Promise<void>((resolve) => term.write(writes.join(''), resolve));
    const lines = Array.from({ length: ROWS }, (_, at) => term.buffer.active.getLine(at)?.translateToString(true) ?? '');
    term.dispose();
    return lines;
  };
  /** 1-based screen cell of `text` (first row that has it, at or after row `from`). */
  const cellOf = async (text: string, from = 1): Promise<{ x: number; y: number }> => {
    const lines = await screen();
    for (let at = from - 1; at < lines.length; at++) {
      const col = lines[at]!.toLowerCase().indexOf(text.toLowerCase());
      if (col >= 0) return { x: col + 1, y: at + 1 };
    }
    throw new Error(`«${text}» not on screen:\n${lines.join('\n')}`);
  };
  const rightClick = (cell: { x: number; y: number }): void => { app.key(press(2, cell.x, cell.y)); app.key(release(2, cell.x, cell.y)); };
  const leftClick = (cell: { x: number; y: number }): void => { app.key(press(0, cell.x, cell.y)); app.key(release(0, cell.x, cell.y)); };
  return { app, requests, typed, screen, cellOf, rightClick, leftClick, text: async () => (await screen()).join('\n'), panes: () => panes };
}

const closes = (requests: readonly ElsRequest[]) => requests.filter((one) => one.op === 'close');

test('right-click on a top-row tab → the tab menu (each item with its shortcut) → Close → the tab is gone, no confirm', async () => {
  const h = harness([pane('w1', 'p1', 'alpha', 'idle'), pane('w1', 'p2', 'bravo', 'idle')]);
  await h.app.start('p1');
  const tab = await h.cellOf('bravo');                              // the top row draws the space's tabs
  expect(tab.y).toBe(1);
  h.rightClick(tab);
  const menu = await h.text();
  expect(menu).toMatch(/Close tab\s+ctrl\+b x/);
  expect(menu).toMatch(/Rename tab\s+ctrl\+b ,/);
  expect(menu).toMatch(/Move to space\s+ctrl\+b m/);
  expect(menu).not.toContain('Duplicate');                           // els has no door that copies a tab
  h.leftClick(await h.cellOf('Close tab', 2));
  await settle();
  expect(closes(h.requests)).toEqual([{ op: 'close', pane: 'p2', confirmed: true }]);   // the request ctrl+b x's «y» sends
  expect(h.panes().map((one) => one.pane)).toEqual(['p1']);
  expect(await h.text()).not.toContain('Close tab');
  expect(h.typed).toEqual([]);                                       // nothing reached the shell
});

test('right-click on a side-list row → the same menu; Esc closes it and nothing is closed', async () => {
  const h = harness([pane('w1', 'p1', 'alpha', 'idle'), pane('w1', 'p2', 'bravo', 'idle')]);
  await h.app.start('p1');
  const lines = await h.screen();
  const y = lines.findIndex((line, at) => at > 0 && line.slice(0, 28).includes('bravo')) + 1;
  expect(y).toBeGreaterThan(1);
  h.rightClick({ x: 6, y });
  expect(await h.text()).toContain('Close tab');
  h.app.key('\u001b');
  await settle(80);                                                  // a bare Esc is held briefly (it may start a sequence)
  expect(await h.text()).not.toContain('Close tab');
  expect(closes(h.requests)).toEqual([]);
  expect(h.typed).toEqual([]);
});

test('a click outside the menu closes it and does nothing else', async () => {
  const h = harness([pane('w1', 'p1', 'alpha', 'idle'), pane('w1', 'p2', 'bravo', 'idle')]);
  await h.app.start('p1');
  h.rightClick(await h.cellOf('bravo'));
  expect(await h.text()).toContain('Close tab');
  h.leftClick({ x: 150, y: 20 });
  await settle();
  expect(await h.text()).not.toContain('Close tab');
  expect(closes(h.requests)).toEqual([]);
  expect(h.typed).toEqual([]);                                       // the outside press went nowhere
});

test('right-click on the OP tab → Close → asks once; n keeps it, y closes it through the same door', async () => {
  const h = harness([pane('w1', 'p1', 'alpha', 'idle'), pane('w1', 'pop', 'opseat', 'idle', { seat: 'OP' })]);
  await h.app.start('p1');
  h.rightClick(await h.cellOf('opseat'));
  h.leftClick(await h.cellOf('Close tab', 2));
  await settle();
  expect(await h.text()).toContain('Close the OP tab');
  expect(closes(h.requests)).toEqual([]);
  h.app.key('n');
  await settle();
  expect(closes(h.requests)).toEqual([]);
  h.rightClick(await h.cellOf('opseat'));
  h.leftClick(await h.cellOf('Close tab', 2));
  h.app.key('y');
  await settle();
  expect(closes(h.requests)).toEqual([{ op: 'close', pane: 'pop', confirmed: true }]);
});

test('right-click on a dead (exited) tab → Close works', async () => {
  const h = harness([pane('w1', 'p1', 'alpha', 'idle'), pane('w1', 'pdead', 'deadtab', 'exited', { exitCode: 0 })]);
  await h.app.start('p1');
  h.rightClick(await h.cellOf('deadtab'));
  h.leftClick(await h.cellOf('Close tab', 2));
  await settle();
  expect(closes(h.requests)).toEqual([{ op: 'close', pane: 'pdead', confirmed: true }]);
  expect(h.panes().map((one) => one.pane)).toEqual(['p1']);
});

test('Rename tab from the menu = ctrl+b , on that tab (selected first); Move to space = ctrl+b m (the space picker)', async () => {
  const h = harness([pane('w1', 'p1', 'alpha', 'idle'), pane('w1', 'p2', 'bravo', 'idle'), pane('w2', 'p3', 'charlie', 'idle')]);
  await h.app.start('p1');
  h.rightClick(await h.cellOf('bravo'));
  h.app.key('\u001b[B'); h.app.key('\r');                            // keys work in the menu too: ↓ Rename tab, Enter
  await settle();
  expect(await h.text()).not.toContain('Close tab');
  h.app.key('zulu'); h.app.key('\r');                               // the ctrl+b , prompt, on the right-clicked tab
  await settle();
  expect(h.requests.filter((one) => one.op === 'rename')).toEqual([{ op: 'rename', kind: 'tab', id: 't-p2', name: 'zulu' }]);
  h.rightClick(await h.cellOf('bravo'));
  h.leftClick(await h.cellOf('Move to space', 2));
  await settle();
  expect(await h.text()).toContain('Move tab to space');
  expect(closes(h.requests)).toEqual([]);
});

test('pure parts: a right press on a tab or a side row is «tab-menu», a left press still selects; the item list and the guard', () => {
  const layout = { cols: 80, rows: 24, sidebarWidth: 28, sidebar: [{ y: 2, ws: 'w1', pane: 'p1' }], tabs: [{ from: 0, to: 6, pane: 'p1' }] };
  expect(interpretMouse({ button: 2, x: 31, y: 1, release: false, bytes: '' }, layout)).toEqual({ kind: 'tab-menu', pane: 'p1' });
  expect(interpretMouse({ button: 0, x: 31, y: 1, release: false, bytes: '' }, layout)).toEqual({ kind: 'select', pane: 'p1' });
  expect(interpretMouse({ button: 2, x: 5, y: 2, release: false, bytes: '' }, layout)).toEqual({ kind: 'tab-menu', pane: 'p1' });
  expect(interpretMouse({ button: 6, x: 5, y: 2, release: false, bytes: '' }, layout)).toEqual({ kind: 'select', pane: 'p1' });   // shift+right = not the tab menu: the old click (select)
  expect(tabMenuItems({ canClose: false, canRename: false, canMove: false }).map((item) => item.enabled)).toEqual([false, false, false]);
  expect([isGuardedTab({ seat: 'OP' }), isGuardedTab({ master: true }), isGuardedTab({ seat: 'TC' }), isGuardedTab({ seat: 'OP', remote: 'msb1' })]).toEqual([true, true, false, false]);
});
