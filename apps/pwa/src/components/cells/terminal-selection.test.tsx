// SHARE-INTO-CHAT-AND-ROOM — text selected in a terminal goes to the «where to?» window by a right-click on it.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, createElement } from 'react';
import { parseHTML } from 'linkedom';
import { cellLayout, cellLayoutPolicy, type CellState } from '@/lib/cell-layout';
import { SHARE_EVENT, type ShareRequest } from '@/lib/share-into';
import { selectionItem } from '@/lib/terminal-selection';
import { SHARED_TEXT_MAX } from '../../../../../src/share/shared-thing';
import { CellArea } from './CellArea';

const before = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement, Node: globalThis.Node, Event: globalThis.Event, CustomEvent: globalThis.CustomEvent,
  act: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT };
let root: import('react-dom/client').Root, host: HTMLElement, picked = '', programTakesMouse = false;
const asked: ShareRequest[] = [];

beforeEach(async () => {
  picked = ''; programTakesMouse = false; asked.length = 0;
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  Object.assign(window, { innerWidth: 1440, innerHeight: 900 });
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true });
  window.addEventListener(SHARE_EVENT, (event: Event) => { event.preventDefault(); asked.push((event as CustomEvent<ShareRequest>).detail); });
  host = document.getElementById('root')!;
  root = (await import('react-dom/client')).createRoot(host);
  const policy = cellLayoutPolicy();
  const state: CellState = { cells: [{ id: 't', kind: 'terminal', terminalId: 'pty', launcher: 'shell' }], focus: 't', companion: null, stripTop: [], view: 'focus', sizes: { focusRatio: null, driverRatio: null }, driving: null };
  await act(async () => root.render(createElement(CellArea, { cells: state.cells, focusId: 't', layout: cellLayout(policy, state, 1000, 700, { sidebar: false, windowWidth: 1440 }), policy, box: { w: 1000, h: 700 },
    label: () => 'Shell', onFocus: () => {}, onClose: () => {},
    renderBody: () => createElement('div', { 'data-xterm-host': '', ref: (el: HTMLElement | null) => {
      if (!el) return;
      Object.assign(el, { __elanousTerm: { getSelection: () => picked } });
      el.addEventListener('contextmenu', (event) => { if (programTakesMouse) event.preventDefault(); });
    } }) })));
});
afterEach(async () => { await act(async () => root.unmount()); const { act: flag, ...rest } = before; Object.assign(globalThis, rest, { IS_REACT_ACT_ENVIRONMENT: flag }); });

const rightClick = async (selector: string): Promise<boolean> => {
  const event = Object.assign(new Event('contextmenu', { bubbles: true, cancelable: true }), { clientX: 300, clientY: 200 });
  await act(async () => { host.querySelector(selector)!.dispatchEvent(event); });
  return event.defaultPrevented;
};
const send = () => host.querySelector('[data-el="desktop.cell.send-selection"]');

test('a right-click on selected terminal text offers to send it, and the window gets that text', async () => {
  picked = 'error: port 3000 is in use\n  at listen';
  expect(await rightClick('[data-xterm-host]')).toBe(true);
  picked = ''; // more output came: what was selected at the click is what goes
  await act(async () => { send()!.dispatchEvent(new Event('click', { bubbles: true })); });
  expect(asked).toEqual([{ items: [{ kind: 'text', title: 'Shell: error: port 3000 is in use', text: 'error: port 3000 is in use\n  at listen' }] }]);
  expect(host.querySelector('[role="menu"]')).toBeNull();
});

test('nothing selected, or a program that takes the mouse: the click stays as it was', async () => {
  picked = '  \n ';
  expect(await rightClick('[data-xterm-host]')).toBe(false);
  expect(host.querySelector('[role="menu"]')).toBeNull();
  picked = 'text'; programTakesMouse = true;
  await rightClick('[data-xterm-host]');
  expect(host.querySelector('[role="menu"]')).toBeNull();
});

test('the menu of the header offers it only while text is selected', async () => {
  await rightClick('[data-cell] > div > div');
  expect(host.querySelector('[role="menu"]')).not.toBeNull();
  expect(send()).toBeNull();
  picked = 'text';
  await rightClick('[data-cell] > div > div');
  expect(send()).not.toBeNull();
});

test('a longer selection goes as a whole text file, a key in it taken out', async () => {
  const key = ['sk', 'ant', 'api03', 'a'.repeat(80)].join('-');
  const item = selectionItem('Shell', `${key}\n${'line\n'.repeat(SHARED_TEXT_MAX)}last`);
  expect([item.kind, item.text, item.file?.name]).toEqual(['file', undefined, 'terminal.txt']);
  const text = await item.file!.text();
  expect(text.endsWith('last')).toBe(true);
  expect(text).not.toContain(key);
  expect(item.title).not.toContain(key);
});
