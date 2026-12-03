// ELS-LAYOUT-MODES — a fresh split shell shows its screen at once (the `read` answer) instead of waiting for the stream's first
// frame; a frame that arrives first is never overwritten by a late read. Literal screens.
import { expect, test } from 'bun:test';
import type { AttachHandlers, Attached } from './attach-client.js';
import { createSplitPanes } from './split-panes-client.js';

const plain = (text: string): string => text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const quiet: Attached = { input: () => {}, resize: () => {}, scroll: () => {}, detach: () => {} };

test('before any frame the pane shows the read screen, not «connecting…»', async () => {
  const panes = createSplitPanes({ attach: () => quiet, render: () => {}, ended: () => {}, note: () => {},
    read: async () => '[screen 10x2]\n$ ready' });
  panes.sync([{ pane: 'ps1', w: 10, h: 2 }]);
  expect(plain(panes.render('ps1', 10, 2)[0]!).trimEnd()).toBe('starting a');   // the read is in flight: one dim line, cut to 10
  await settle();
  expect(panes.render('ps1', 10, 2).map((line) => plain(line).trimEnd())).toEqual(['$ ready', '']);
});

test('a frame that came first wins over a late read', async () => {
  let handlers: AttachHandlers | undefined;
  let answer: (text: string) => void = () => {};
  const panes = createSplitPanes({ attach: (_pane, _size, h) => { handlers = h; return quiet; }, render: () => {}, ended: () => {}, note: () => {},
    read: () => new Promise((resolve) => { answer = resolve; }) });
  panes.sync([{ pane: 'ps1', w: 10, h: 1 }]);
  handlers!.onFrame({ pane: 'ps1', seq: 1, cols: 10, rows: 1, screen: '[screen 10x1]\nlive', back: 0 });
  answer('[screen 10x1]\nstale');
  await settle();
  expect(plain(panes.render('ps1', 10, 1)[0]!).trimEnd()).toBe('live');
});
