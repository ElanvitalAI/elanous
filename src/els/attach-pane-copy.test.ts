// ELS-PANE-COPY · ELS-SIDE-COLLAPSE (대표 12-02 09:1x «사이드탭을 접는 방법 · 단축키로 · 마우스 복사가 메인 탭 영역만»).
// A left drag over a pane that does not track its own mouse is the view's own selection, clamped to the pane (the side list
// and the tab row never ride along), copied on release (herdr selection.rs). ctrl+b b collapses the side list: the pane
// gets the whole width and the status line says the list is hidden.
// Expectations are literals (cells, bytes and words a person sees), never built from the code under test.
import { expect, test } from 'bun:test';
import type { AttachHandlers, Attached } from './attach-client.js';
import { createAttachApp } from './attach-app.js';
import type { ElsResult } from './core.js';
import { ENTER_VIEW, LEAVE_VIEW } from './attach-view.js';
import { clampCell, copyText, frameCells, highlightSelection, osc52, preferOsc52, selectionText } from './pane-selection.js';

type FramePayload = Parameters<AttachHandlers['onFrame']>[0];
const plain = (text: string): string => text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
const listing = JSON.stringify({ workspaces: [], tabs: [], panes: [{ address: 'w1/t1/p1', workspace: 'name-w1', pane: 'p1', title: 'shell', state: 'idle' }] });
const FRAME = '[screen 51x22 scrolled-back=0]\nhello world\nsecond line\n';

function harness(remembered: { sidebar?: boolean } = {}) {
  const attachments: { typed: string[]; resizes: [number, number][]; handlers: AttachHandlers }[] = [];
  const writes: string[] = [];
  const copied: string[] = [];
  const saved: { sidebar: boolean }[] = [];
  const app = createAttachApp({
    request: async (request): Promise<ElsResult> => (request.op === 'ls' ? { exitCode: 0, message: listing } : { exitCode: 0, message: '' }),
    attach: (_pane, _size, handlers): Attached => {
      const entry = { typed: [] as string[], resizes: [] as [number, number][], handlers };
      attachments.push(entry);
      return { input: (bytes) => { entry.typed.push(bytes); }, resize: (cols, rows) => { entry.resizes.push([cols, rows]); }, scroll: () => {}, detach: () => {} };
    },
    write: (text) => { writes.push(text); },
    size: () => ({ cols: 80, rows: 24 }),
    cwd: '/work',
    env: {},
    setInterval: () => 0,
    clearInterval: () => {},
    pollMs: 60_000,
    chatCommand: ['elanous'],
    memory: { load: () => remembered, save: (state) => { saved.push(state); } },
    copy: (text) => { copied.push(text); },
  });
  const frame = (extra: Partial<FramePayload> = {}): void => attachments.at(-1)!.handlers.onFrame({ pane: 'p1', seq: 1, cols: 51, rows: 22, back: 0, screen: FRAME, ...extra } as FramePayload);
  return { app, attachments, writes, copied, saved, frame, lastScreen: () => plain(writes.at(-1) ?? '') };
}

// 80×24 with the side list: 28 list columns + the divider, so the pane's first column is screen x=30; the tab row is y=1,
// so the pane's first row is screen y=2.
test('drag inside the pane copies only the pane text (no side list cells) and nothing reaches a shell pane', async () => {
  const h = harness();
  await h.app.start('p1');
  h.frame();
  h.app.key('\u001b[<0;30;2M');                                  // press on «h»
  h.app.key('\u001b[<32;34;2M');                                 // drag to «o»
  h.app.key('\u001b[<0;34;2m');                                  // release
  expect(h.copied).toEqual(['hello']);
  expect(h.lastScreen()).toContain('Copied 5 characters');
  expect(h.attachments[0]!.typed).toEqual([]);
});

test('a drag that leaves the pane over the side list is clamped to the pane\'s first column', async () => {
  const h = harness();
  await h.app.start('p1');
  h.frame();
  h.app.key('\u001b[<0;36;2M');                                  // press on «w» of «world»
  h.app.key('\u001b[<32;3;3M');                                  // drag far left, into the side list, one row down
  expect(h.writes.at(-1)).toContain('\u001b[7m');               // the selection is drawn while dragging
  h.app.key('\u001b[<0;3;3m');
  expect(h.copied).toEqual(['world\ns']);
});

test('a click without a drag copies nothing', async () => {
  const h = harness();
  await h.app.start('p1');
  h.frame();
  h.app.key('\u001b[<0;30;2M\u001b[<0;30;2m');
  expect(h.copied).toEqual([]);
});

test('a pane that tracks its own mouse keeps getting the press, the drag and the release', async () => {
  const h = harness();
  await h.app.start('p1');
  h.frame({ wheelRoute: 'mouse-sgr' } as Partial<FramePayload>);
  h.app.key('\u001b[<0;40;5M');
  h.app.key('\u001b[<32;42;5M');
  h.app.key('\u001b[<0;42;5m');
  expect(h.copied).toEqual([]);
  expect(h.attachments[0]!.typed).toEqual(['\u001b[<0;40;5M', '\u001b[<32;42;5M', '\u001b[<0;42;5m']);
});

test('ctrl+b b collapses the side list: the pane takes the full width, the status line says so; ctrl+b b brings it back', async () => {
  const h = harness();
  await h.app.start('p1');
  h.frame();
  h.app.key('\u0002b');
  expect(h.attachments[0]!.resizes.at(-1)).toEqual([80, 22]);
  expect(h.lastScreen()).toContain('◂ Side list hidden (ctrl+b b)');
  expect(h.saved.at(-1)!.sidebar).toBe(false);
  // collapsed: the pane starts at screen x=1 — a drag from x=1 copies from the pane's first column
  h.app.key('\u001b[<0;1;3M\u001b[<32;6;3M\u001b[<0;6;3m');
  expect(h.copied).toEqual(['second']);
  h.app.key('\u0002b');
  expect(h.attachments[0]!.resizes.at(-1)).toEqual([51, 22]);
  expect(h.lastScreen()).not.toContain('Side list hidden');
  expect(h.saved.at(-1)!.sidebar).toBe(true);
});

test('a remembered collapsed list starts collapsed and says so', async () => {
  const h = harness({ sidebar: false });
  await h.app.start('p1');
  h.frame();
  expect(h.lastScreen()).toContain('◂ Side list hidden (ctrl+b b)');
});

test('the app view asks for drag reports (1002) on entry and turns them off on leave', () => {
  expect(ENTER_VIEW).toContain('\u001b[?1002h');
  expect(LEAVE_VIEW).toContain('\u001b[?1002l');
});

test('pure: cells, clamp, stream selection, highlight, OSC 52', () => {
  expect(frameCells('[screen 4x2 scrolled-back=0]\n\u001b[31m한a\u001b[0m\nb')).toEqual([['한', '', 'a'], ['b']]);
  expect(clampCell({ row: -3, col: 99 }, 10, 5)).toEqual({ row: 0, col: 9 });
  const frame = '[screen 11x2 scrolled-back=0]\nhello world\nsecond line';
  expect(selectionText(frame, { anchor: { row: 1, col: 5 }, cursor: { row: 0, col: 6 }, dragged: true }, 11)).toBe('world\nsecond');
  expect(selectionText(frame, { anchor: { row: 0, col: 0 }, cursor: { row: 0, col: 10 }, dragged: true }, 20)).toBe('hello world');
  expect(highlightSelection(frame, { anchor: { row: 0, col: 0 }, cursor: { row: 0, col: 4 }, dragged: true }, 11))
    .toBe('[screen 11x2 scrolled-back=0]\n\u001b[7mhello\u001b[27m world\nsecond line');
  expect(osc52('hi')).toBe('\u001b]52;c;aGk=\u0007');
});

test('clipboard: pbcopy on a local Mac; OSC 52 over SSH, off a Mac, or when pbcopy fails', () => {
  expect(preferOsc52({}, 'darwin')).toBe(false);
  expect(preferOsc52({ SSH_CONNECTION: '1 2 3 4' }, 'darwin')).toBe(true);
  expect(preferOsc52({}, 'linux')).toBe(true);
  const writes: string[] = [];
  const native: string[] = [];
  copyText('hi', {}, (bytes) => writes.push(bytes), (text) => { native.push(text); return true; }, 'darwin');
  expect([native, writes]).toEqual([['hi'], []]);
  copyText('hi', { SSH_TTY: '/dev/ttys001' }, (bytes) => writes.push(bytes), (text) => { native.push(text); return true; }, 'darwin');
  copyText('hi', {}, (bytes) => writes.push(bytes), () => false, 'darwin');
  expect([native, writes]).toEqual([['hi'], ['\u001b]52;c;aGk=\u0007', '\u001b]52;c;aGk=\u0007']]);
});
