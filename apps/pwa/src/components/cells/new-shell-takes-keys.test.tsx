import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, createElement, useEffect, useRef } from 'react';
import { parseHTML } from 'linkedom';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import type { DaemonClient } from '@/lib/daemon-client';
import { CellShell } from './CellShell';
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

function FakeTerminal({ takeInitialFocus }: { sessionId: string; terminalId: string; takeInitialFocus?: () => boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const apply = () => { if (takeInitialFocus?.()) ref.current?.focus(); };
    if (deferFocus) finishFocus = apply; else apply();
  }, []);
  return createElement('input', { 'data-fake-terminal': '', ref, onKeyDown: (e: { key: string }) => received.push(e.key) });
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
