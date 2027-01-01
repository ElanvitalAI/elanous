import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, createElement, useEffect, useRef } from 'react';
import { parseHTML } from 'linkedom';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import type { DaemonClient } from '@/lib/daemon-client';
import { CellShell } from './CellShell';
import { SELECT_DESKTOP_MODE_EVENT } from '@/lib/desktop-space';
import { cellLayoutPolicy, defaultCellState, openCell, saveCellState } from '@/lib/cell-layout';

const originals = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement, Node: globalThis.Node, Event: globalThis.Event, CustomEvent: globalThis.CustomEvent, navigator: globalThis.navigator, ResizeObserver: (globalThis as { ResizeObserver?: unknown }).ResizeObserver, act: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT };
let root: import('react-dom/client').Root;
let host: HTMLElement;
let active: Element | null;
let received: string[];
let deferFocus = false;
let finishFocus: (() => void) | undefined;

beforeEach(async () => {
  received = [];
  deferFocus = false;
  finishFocus = undefined;
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  const memory = new Map<string, string>();
  const storage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => { memory.set(k, v); }, removeItem: (k: string) => { memory.delete(k); } };
  Object.assign(window, { localStorage: storage, innerWidth: 1440, location: { search: '', origin: 'https://app.elanous.local', pathname: '/app/chat/' } });
  Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1200 });
  Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 });
  active = window.document.body;
  Object.defineProperty(window.document, 'activeElement', { configurable: true, get: () => active?.isConnected ? active : window.document.body });
  window.HTMLElement.prototype.focus = function () { active = this as unknown as Element; };
  class NoResize { observe() {} disconnect() {} }
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, ResizeObserver: NoResize, navigator: { userAgent: 'Electron Windows', platform: 'Win32' } });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.getElementById('root')!;
  const { createRoot } = await import('react-dom/client');
  root = createRoot(host);
});

afterEach(async () => { await act(async () => root.unmount()); Object.assign(globalThis, originals); (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = originals.act; });

function FakeTerminal({ terminalId, takeInitialFocus, keyTurn = 0 }: { sessionId: string; terminalId: string; takeInitialFocus?: () => boolean; keyTurn?: number }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const apply = () => { if (takeInitialFocus?.()) ref.current?.focus(); };
    if (deferFocus) finishFocus = apply; else apply();
  }, []);
  useEffect(() => { if (keyTurn > 0 && takeInitialFocus?.()) ref.current?.focus(); }, [keyTurn]);
  return createElement('input', { 'data-fake-terminal': terminalId, ref, onKeyDown: (e: { key: string }) => received.push(e.key) });
}

async function mount(auto = false) {
  if (auto) {
    const policy = cellLayoutPolicy();
    const state = openCell(defaultCellState(policy, () => 'chat-main'), { id: 'auto', kind: 'terminal', terminalId: 'auto-term', launcher: 'shell' }, policy);
    saveCellState(window.localStorage, policy, null, state);
  }
  const shell = { id: 'shell', label: 'Shell', command: '', key: 's', installed: true, signedIn: null, install: '' };
  const client = { fetchJson: async () => ({ launchers: [shell] }) } as unknown as DaemonClient;
  const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: 'conversation-1', setSessionId: () => {} };
  await act(async () => root.render(createElement(DaemonContext.Provider, { value: daemon }, createElement(CellShell, { Terminal: FakeTerminal, children: createElement('input', { 'data-chat': '' }) }))));
}

test('a person picks Shell and the new terminal receives keys without another click', async () => {
  await mount();
  const add = host.querySelector('button[aria-label="New terminal cell"]') as HTMLButtonElement;
  expect(add).not.toBeNull();
  await act(async () => add.click());
  const shell = host.querySelector('[data-terminal-launcher-option="shell"]') as HTMLButtonElement;
  expect(shell).not.toBeNull();
  await act(async () => shell.click());
  const terminal = host.querySelector('[data-fake-terminal]') as HTMLInputElement;
  expect(document.activeElement).toBe(terminal);
  const key = new window.Event('keydown', { bubbles: true }) as KeyboardEvent;
  Object.defineProperty(key, 'key', { value: 'Enter' });
  await act(async () => document.activeElement!.dispatchEvent(key));
  expect(received).toEqual(['Enter']);
});

test('a Shell named in the menu receives keys as soon as it opens', async () => {
  await mount();
  await act(async () => { window.dispatchEvent(new window.CustomEvent('elanous:terminal-panes', { detail: { action: 'new', launcher: 'shell' } })); });
  const terminal = host.querySelector('[data-fake-terminal]') as HTMLInputElement;
  expect(terminal).not.toBeNull();
  expect(document.activeElement).toBe(terminal);
  const key = new window.Event('keydown', { bubbles: true }) as KeyboardEvent;
  Object.defineProperty(key, 'key', { value: 'Enter' });
  await act(async () => document.activeElement!.dispatchEvent(key));
  expect(received).toEqual(['Enter']);
});

test('a delayed terminal does not steal focus after the person returns to chat', async () => {
  deferFocus = true;
  await mount();
  await act(async () => (host.querySelector('button[aria-label="New terminal cell"]') as HTMLButtonElement).click());
  await act(async () => (host.querySelector('[data-terminal-launcher-option="shell"]') as HTMLButtonElement).click());
  const chat = host.querySelector('[data-chat]') as HTMLInputElement;
  chat.focus();
  expect(finishFocus).toBeDefined();
  finishFocus!();
  expect(document.activeElement).toBe(chat);
});

test('an automatically opened shell does not take keyboard focus from chat', async () => {
  const chat = document.createElement('input');
  document.body.appendChild(chat);
  chat.focus();
  await mount(true);
  expect(host.querySelector('[data-fake-terminal]')).not.toBeNull();
  expect(document.activeElement).toBe(chat);
});

// TERMINAL-TAKES-THE-KEYS — the desktop app: Terminal is pressed in the left menu, and what is typed next is the terminal's.
async function desktopApp(entry: '' | '?mode=terminal' = '') {
  const policy = cellLayoutPolicy();
  let state = defaultCellState(policy, () => 'chat-main');
  for (const id of ['one', 'two']) state = openCell(state, { id, kind: 'terminal', terminalId: `${id}-term`, launcher: 'shell' }, policy);
  saveCellState(window.localStorage, policy, null, state); // «two» is the one in use
  window.location.search = entry;
  Object.assign(window.location, { href: `https://app.elanous.local/app/chat/${entry}` });
  Object.assign(window, { history: { replaceState() {}, state: null } });
  menu = document.createElement('a');
  document.body.appendChild(menu);
  menu.focus(); // the press on the menu leaves the keyboard there
  const shell = { id: 'shell', label: 'Shell', command: '', key: 's', installed: true, signedIn: null, install: '' };
  const client = { fetchJson: async () => ({ launchers: [shell] }) } as unknown as DaemonClient;
  const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: 'conversation-1', setSessionId: () => {} };
  await act(async () => root.render(createElement(DaemonContext.Provider, { value: daemon }, createElement(CellShell, { desktopSpaces: true, Terminal: FakeTerminal, children: createElement('textarea', { 'data-chat': '' }) }))));
}
let menu: HTMLElement;
const press = (mode: 'chat' | 'terminal') => act(async () => { menu.focus(); window.dispatchEvent(new window.CustomEvent(SELECT_DESKTOP_MODE_EVENT, { detail: mode })); });
const inUse = () => (document.activeElement as HTMLElement).getAttribute('data-fake-terminal');

test('Terminal pressed in the menu: the terminal in use takes the keys, again after Chat, and again when it is pressed twice', async () => {
  await desktopApp();
  expect(document.activeElement).toBe(menu); // Chat is in front: nothing moves
  await press('terminal');
  expect(inUse()).toBe('two-term');
  await press('chat');
  expect(document.activeElement).toBe(menu);
  await press('terminal');
  expect(inUse()).toBe('two-term');
  await press('terminal');
  expect(inUse()).toBe('two-term');
});

test('a return from another page (Design): the page starts with the terminals and the terminal in use takes the keys', async () => {
  await desktopApp('?mode=terminal');
  expect(inUse()).toBe('two-term');
});

test('a field the person writes in keeps the keyboard when the terminals come to the front', async () => {
  await desktopApp();
  const field = document.createElement('input');
  document.body.appendChild(field);
  field.focus();
  await act(async () => { window.dispatchEvent(new window.CustomEvent(SELECT_DESKTOP_MODE_EVENT, { detail: 'terminal' })); });
  expect(document.activeElement).toBe(field);
});
