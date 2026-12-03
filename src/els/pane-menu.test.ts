// ELS-RIGHTCLICK-SPLIT — the right-click menu: items, box, hit-testing, keys. Literal expectations (rule 11).
import { expect, test } from 'bun:test';
import { openPaneMenu, paneMenuBox, paneMenuHit, paneMenuItems, paneMenuKey } from './pane-menu.js';

const strip = (text: string): string => text.replace(/\u001b\[[0-9;]*m/g, '');
const all = { canSplitRight: true, canSplitDown: true, canRename: true, canClose: true };

test('items: split right · split down · close · rename (rename only for the tab pane)', () => {
  expect(paneMenuItems(all).map((item) => item.label)).toEqual(['Split right (vertical)', 'Split down (horizontal)', 'Close pane', 'Rename tab']);
  expect(paneMenuItems({ ...all, canRename: false }).map((item) => item.action)).toEqual(['split-right', 'split-down', 'close']);
  expect(paneMenuItems({ ...all, canSplitRight: false }).map((item) => item.enabled)).toEqual([false, true, true, true]);
});

test('box: drawn at the pointer with a frame, pushed back on screen at the edges', () => {
  const state = openPaneMenu(paneMenuItems(all), 10, 3);
  const box = paneMenuBox(state, { cols: 100, rows: 30 }, 30);
  expect({ x: box.x, y: box.y, width: box.width }).toEqual({ x: 10, y: 3, width: 30 });
  expect(box.lines.map(strip)).toEqual([
    '┌────────────────────────────┐',
    '│ Split right (vertical)     │',
    '│ Split down (horizontal)    │',
    '│ Close pane         ctrl+b x│',
    '│ Rename tab         ctrl+b ,│',
    '└────────────────────────────┘',
  ]);
  const corner = paneMenuBox(openPaneMenu(paneMenuItems(all), 95, 28), { cols: 100, rows: 30 }, 30);
  expect({ x: corner.x, y: corner.y }).toEqual({ x: 70, y: 24 });
  const narrow = paneMenuBox(state, { cols: 20, rows: 30 }, 30);
  expect(narrow.x).toBe(0);
  expect(narrow.width).toBe(20);
  expect(strip(narrow.lines[1]!)).toBe('│ Split right (vert│');
});

test('hit-testing: items by row, the frame, outside', () => {
  const items = paneMenuItems(all);
  const box = paneMenuBox(openPaneMenu(items, 10, 3), { cols: 100, rows: 30 }, 30);
  expect(paneMenuHit(box, items, 12, 4)).toEqual({ kind: 'item', index: 0 });
  expect(paneMenuHit(box, items, 12, 5)).toEqual({ kind: 'item', index: 1 });
  expect(paneMenuHit(box, items, 12, 7)).toEqual({ kind: 'item', index: 3 });
  expect(paneMenuHit(box, items, 12, 3)).toEqual({ kind: 'frame' });
  expect(paneMenuHit(box, items, 10, 4)).toEqual({ kind: 'frame' });
  expect(paneMenuHit(box, items, 9, 4)).toEqual({ kind: 'outside' });
  expect(paneMenuHit(box, items, 12, 9)).toEqual({ kind: 'outside' });
});

test('keys: ↓/↑ skip disabled rows, Enter picks, Esc closes, other keys are eaten', () => {
  const state = openPaneMenu(paneMenuItems({ ...all, canSplitDown: false }), 0, 0);
  expect(state.cursor).toBe(0);
  const down = paneMenuKey(state, '\u001b[B');
  expect(down.state.cursor).toBe(2);                              // «Split down» is greyed out
  expect(paneMenuKey(down.state, '\r')).toEqual({ state: down.state, pick: 'close', close: true });
  expect(paneMenuKey(state, '\u001b[A').state.cursor).toBe(3);    // wraps to the last row
  expect(paneMenuKey(state, '\u001b')).toEqual({ state, close: true });
  expect(paneMenuKey(state, 'z')).toEqual({ state });
  const none = openPaneMenu(paneMenuItems({ canSplitRight: false, canSplitDown: false, canRename: false, canClose: false }), 0, 0);
  expect(paneMenuKey(none, '\r')).toEqual({ state: none });
});
