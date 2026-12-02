// ELS-RIGHT-SIDETAB (대표 12-02 09:3x · 09:4x · 10:2x): the right slot — shell / files views, ctrl+b e show/collapse, < > border
// (tmux repeat), mouse drag on the border, hidden when the terminal cannot keep the main pane, the tab's folder followed.
// Expectations are literals (cells, bytes and words a person sees), never built from the code under test.
import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AttachHandlers, Attached } from './attach-client.js';
import { createAttachApp } from './attach-app.js';
import { composeView } from './attach-view.js';
import type { ElsRequest } from './server.js';
import type { ElsResult } from './core.js';
import { createRightViews, rightNeedsCols, rightWidthFor, type RightView, type RightViewDef } from './right-panel.js';
import { createFileExplorerView, resolveGoto } from './right-views/file-explorer.js';
import { loadRightPanelPolicy, parseRightPanelPolicy } from './right-panel-policy.js';
import { followCwdText } from './right-views/shell.js';
import { rightViewOf } from './right-views/index.js';

const plain = (text: string): string => text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
const root = mkdtempSync(join(tmpdir(), 'els-right-'));
const dirA = join(root, 'projA');
const dirB = join(root, 'projB');
mkdirSync(join(dirA, 'alpha'), { recursive: true });
writeFileSync(join(dirA, 'note.txt'), 'hello\n');
mkdirSync(join(dirB, 'beta', 'deep'), { recursive: true });
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

// 출처: #41961 — the numbers written in graphs/policies/els-right-panel.yaml (the pack this PR ships), as literals.
const POLICY = { mainMinCols: 60, minCols: 24, maxCols: 100, defaultCols: 36, resizeStepCols: 2, repeatMs: 600 };

test('policy: the shipped YAML pack reads as these numbers; a broken field is named', () => {
  expect(loadRightPanelPolicy()).toEqual(POLICY);
  expect(() => parseRightPanelPolicy('version: 1\nright_panel:\n  main_min_cols: 60\n')).toThrow('right_panel.min_cols');
  expect(() => parseRightPanelPolicy('version: 2\n')).toThrow('version must be 1');
});

test('slot width: default 36, shrinks to the room left for a 60-column main pane, hidden (forced) below it or under 80', () => {
  expect(rightWidthFor(200, 29, true, 36, 80, POLICY)).toEqual({ width: 36, forced: false });
  expect(rightWidthFor(120, 29, true, 36, 80, POLICY)).toEqual({ width: 30, forced: false });     // 120 − 29 − 60 − 1 = 30
  expect(rightWidthFor(113, 29, true, 36, 80, POLICY)).toEqual({ width: 0, forced: true });      // 23 < 24
  expect(rightWidthFor(79, 0, true, 36, 80, POLICY)).toEqual({ width: 0, forced: true });
  expect(rightWidthFor(200, 29, false, 36, 80, POLICY)).toEqual({ width: 0, forced: false });
  expect(rightWidthFor(400, 0, true, 500, 80, POLICY)).toEqual({ width: 100, forced: false });
  expect(rightNeedsCols(29, 80, POLICY)).toBe(114);
  expect(rightNeedsCols(0, 80, POLICY)).toBe(85);
});

test('registry: a second (fake) view is switched to with its own state; the first keeps its own', () => {
  const made: string[] = [];
  const fake = (id: string): RightViewDef => ({ id, title: id.toUpperCase(), create: (): RightView => {
    made.push(id);
    let count = 0;
    return { id, title: id.toUpperCase(), render: () => [`${id} ${count}`], key: () => { count++; return 'consumed'; } };
  } });
  const views = createRightViews([fake('one'), fake('vault')], { changed: () => {}, home: '/home/x' }, 'vault');
  expect(views.currentId()).toBe('vault');
  views.current()!.key('j'); views.current()!.key('j');
  expect(views.cycle()).toBe('one');
  views.current()!.key('j');
  expect(views.current()!.render({ w: 10, h: 1 }, true)).toEqual(['one 1']);
  expect(views.cycle()).toBe('vault');
  expect(views.current()!.render({ w: 10, h: 1 }, true)).toEqual(['vault 2']);
  expect(made).toEqual(['vault', 'one']);                       // each made once, on first show
  expect(views.pick('nope')).toBe(false);
  expect(rightViewOf('files')).toBe('files');
  expect(rightViewOf('obsidian?')).toBe('shell');
});

test('compose: the slot is drawn right of the pane behind its own │, every row the terminal width', () => {
  const screen = composeView({ cols: 40, rows: 4, sidebar: null, frame: '[screen 29x3 scrolled-back=0]\nleft\n', status: 'st', right: { width: 10, lines: ['RIGHT', 'two'] } });
  const rows = plain(screen).split('\r\n');
  expect(rows[0]).toBe(`${'left'.padEnd(29)}│RIGHT     `);
  expect(rows[1]).toBe(`${''.padEnd(29)}│two       `);
  expect(rows[2]).toBe(`${''.padEnd(29)}│          `);
});

test('files view: follows the tab folder, walks into folders, «: go to» a relative path, Esc gives the keys back', () => {
  const view = createFileExplorerView({ changed: () => {}, home: root });
  view.cwdChange!({ dir: dirA, host: '' });
  let shown = view.render({ w: 30, h: 8 }, true).map(plain).join('\n');
  expect(shown).toContain('▸ alpha/');
  expect(shown).toContain('note.txt');
  expect(view.key('\r')).toBe('consumed');                     // alpha is first (folders first): into it
  expect(view.render({ w: 200, h: 8 }, true).map(plain)[0]).toContain('projA/alpha');
  expect(view.key(':')).toBe('consumed');
  for (const key of [...'../../projB']) view.key(key);
  expect(view.render({ w: 40, h: 9 }, true).map(plain).at(-1)).toBe(' : go to ../../projB ');
  view.key('\r');
  shown = view.render({ w: 200, h: 8 }, true).map(plain).join('\n');
  expect(shown).toContain('projB');
  expect(shown).toContain('▸ beta/');
  expect(view.key('\u001b')).toBe('pass');
  view.cwdChange!({ dir: '/srv/x', host: 'farhost' });
  expect(view.render({ w: 40, h: 6 }, false).map(plain).join('\n')).toContain('remote — not available');
  expect(resolveGoto('~/a', '/x', '/home/u')).toBe('/home/u/a');
  expect(resolveGoto('../b', '/x/y', '/home/u')).toBe('/x/b');
  expect(resolveGoto('  ', '/x', '/home/u')).toBeUndefined();
});

test('shell view: the cd it types for ctrl+b . is single-quoted; a remote tab has no local folder', () => {
  expect(followCwdText({ dir: "/tmp/it's here", host: '' })).toBe("cd -- '/tmp/it'\\''s here'\r");
  expect(followCwdText({ dir: '/srv/x', host: 'farhost' })).toBeUndefined();
});

function harness(rightView: string, cols = { value: 160 }) {
  const listing = JSON.stringify({ workspaces: [], tabs: [], panes: [
    { address: 'w1/t1/p1', workspace: 'name-w1', pane: 'p1', title: 'one', state: 'idle', cwd: dirA },
    { address: 'w1/t2/p2', workspace: 'name-w1', pane: 'p2', title: 'two', state: 'idle', cwd: dirB },
  ] });
  const attachments: { pane: string; typed: string[]; resizes: [number, number][]; size: { cols: number; rows: number }; handlers: AttachHandlers; detached: boolean }[] = [];
  const requests: ElsRequest[] = [];
  const writes: string[] = [];
  const app = createAttachApp({
    request: async (request): Promise<ElsResult> => {
      requests.push(request);
      if (request.op === 'ls') return { exitCode: 0, message: listing };
      if (request.op === 'new') return { exitCode: 0, message: JSON.stringify({ pane: 'pside1' }) };
      return { exitCode: 0, message: '' };
    },
    attach: (pane, size, handlers): Attached => {
      const entry = { pane, typed: [] as string[], resizes: [] as [number, number][], size, handlers, detached: false };
      attachments.push(entry);
      return { input: (bytes) => { entry.typed.push(bytes); }, resize: (c, r) => { entry.resizes.push([c, r]); }, scroll: () => {}, detach: () => { entry.detached = true; } };
    },
    write: (text) => { writes.push(text); },
    size: () => ({ cols: cols.value, rows: 24 }),
    cwd: root,
    env: {},
    setInterval: () => 0,
    clearInterval: () => {},
    pollMs: 60_000,
    chatCommand: ['elanous'],
    memory: { load: () => ({}), save: () => {} },
    rightView,
  });
  const paneOf = (id: string) => attachments.filter((one) => one.pane === id).at(-1)!;
  return { app, attachments, requests, writes, cols, paneOf, screen: () => plain(writes.at(-1) ?? '') };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

test('ctrl+b e shows the files slot (pane 131 → 94 columns), ctrl+b j moves it to the next tab\'s folder, Esc returns the keys', async () => {
  const h = harness('files');
  await h.app.start('p1');
  expect(h.paneOf('p1').size).toEqual({ cols: 131, rows: 22 });
  h.app.key('\u0002e');
  expect(h.paneOf('p1').resizes.at(-1)).toEqual([94, 22]);
  expect(h.screen()).toContain('▸ alpha/');
  expect(h.screen()).toContain('Files has the keys (ctrl+b Tab back)');
  h.app.key('j');                                               // the slot has the keys: the cursor moves, the pane gets nothing
  expect(h.paneOf('p1').typed).toEqual([]);
  h.app.key('\u001b');
  await settle();
  h.app.key('x');
  expect(h.paneOf('p1').typed).toEqual(['x']);
  h.app.key('\u0002j');                                          // next tab → the slot shows that tab's folder
  expect(h.screen()).toContain('▸ beta/');
  h.app.key('\u0002e');                                          // collapse: the pane has the whole width again
  expect(h.paneOf('p2').resizes.at(-1)).toEqual([131, 22]);
  expect(h.screen()).not.toContain('beta/');
});

test('ctrl+b < moves the border left, a bare < > right after repeats (tmux), a drag on the border sets it', async () => {
  const h = harness('files');
  await h.app.start('p1');
  h.app.key('\u0002e');
  h.app.key('\u0002<');
  expect(h.paneOf('p1').resizes.at(-1)).toEqual([92, 22]);
  h.app.key('<');
  expect(h.paneOf('p1').resizes.at(-1)).toEqual([90, 22]);
  h.app.key('>');
  expect(h.paneOf('p1').resizes.at(-1)).toEqual([92, 22]);
  // The slot is 38 wide now: its │ is screen column 160 − 38 = 122. Press there, drag to 114, release.
  h.app.key('\u001b[<0;122;5M');
  h.app.key('\u001b[<32;114;5M');
  h.app.key('\u001b[<0;114;5m');
  expect(h.paneOf('p1').resizes.at(-1)).toEqual([84, 22]);       // 160 − 29 − (46 + 1)
});

test('a terminal too narrow hides the slot whatever was asked, says why, and brings it back when wide again', async () => {
  const h = harness('files');
  await h.app.start('p1');
  h.app.key('\u0002e');
  h.cols.value = 100;
  h.app.resized();
  expect(h.paneOf('p1').resizes.at(-1)).toEqual([71, 22]);
  expect(h.screen()).toContain('▸ Side panel hidden — needs 114 columns');
  h.app.key('\u0002e');                                          // asking again changes nothing while it cannot fit
  expect(h.paneOf('p1').resizes.at(-1)).toEqual([71, 22]);
  expect(h.screen()).toContain('▸ Side panel hidden — needs 114 columns');
  h.cols.value = 160;
  h.app.resized();
  expect(h.paneOf('p1').resizes.at(-1)).toEqual([94, 22]);
  expect(h.screen()).toContain('▸ alpha/');
});

test('shell view: starts one side shell in the tab folder (never a tab), keys go to it, ctrl+b Tab back, ctrl+b . types the cd', async () => {
  const h = harness('shell');
  await h.app.start('p1');
  h.app.key('\u0002e');
  await settle();
  const made = h.requests.filter((one) => one.op === 'new');
  expect(made).toEqual([{ op: 'new', ws: 'els-side', cwd: dirA, command: ['/bin/sh'], title: 'side-shell' }]);
  const shell = h.paneOf('pside1');
  expect(shell.size).toEqual({ cols: 36, rows: 22 });           // 23 slot rows − its title row
  h.app.key('ls\r');
  expect(shell.typed).toEqual(['ls\r']);
  expect(h.paneOf('p1').typed).toEqual([]);
  h.app.key('\u0002\t');                                         // keys back to the tab
  h.app.key('pwd');
  expect(h.paneOf('p1').typed).toEqual(['pwd']);
  h.app.key('\u0002j');                                          // next tab: the shell is NOT cd'd on its own
  expect(shell.typed).toEqual(['ls\r']);
  h.app.key('\u0002.');                                          // … until asked
  expect(shell.typed).toEqual(['ls\r', `cd -- '${dirB}'\r`]);
  h.app.key('\u0002e');                                          // collapse: the stream is dropped, the shell keeps running
  expect(shell.detached).toBe(true);
  h.app.key('\u0002e');                                          // show again: the SAME shell, no second one
  expect(h.attachments.filter((one) => one.pane === 'pside1')).toHaveLength(2);
  expect(h.requests.filter((one) => one.op === 'new')).toHaveLength(1);
});
