// DESKTOP-BROWSER-RAIL — the real UI path: the real SidebarNav rail «Browser» button and the real CellShell on the chat page,
// in one window. Only the outer boundary is stood in for: the daemon client, the desktop main on the other end of the cells
// wire (its console lines go out, its `elanous:cells-native` report comes back) and the element size jsdom cannot measure.
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { act, createElement } from 'react';
import { parseHTML } from 'linkedom';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import type { DaemonClient } from '@/lib/daemon-client';
import { SidebarNav } from '@/components/shell/SidebarNav';
import { cellLayoutPolicy, defaultCellState, openCell, saveCellState } from '@/lib/cell-layout';
import { FOCUS_CELL_EVENT } from '@/lib/desktop-space';
import { CellShell } from './CellShell';

const originals = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement, Node: globalThis.Node, Event: globalThis.Event,
  CustomEvent: globalThis.CustomEvent, navigator: globalThis.navigator, ResizeObserver: (globalThis as { ResizeObserver?: unknown }).ResizeObserver, act: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT };
let root: import('react-dom/client').Root;
let host: HTMLElement;
let lines: string[] = [];
let infoSpy: ReturnType<typeof spyOn> | null = null;
const pushes: string[] = [];
const mapStorage = () => {
  const memory = new Map<string, string>();
  return { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => { memory.set(k, v); }, removeItem: (k: string) => { memory.delete(k); }, clear: () => memory.clear() };
};

beforeEach(async () => {
  lines = [];
  pushes.length = 0;
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  Object.assign(window, { localStorage: mapStorage(), sessionStorage: mapStorage(), innerWidth: 1440, location: { search: '', origin: 'https://app.elanous.local', pathname: '/app/chat/' } });
  // jsdom lays nothing out: give the cell area the size a desktop window has.
  Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1200 });
  Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 });
  class NoResize { observe() {} disconnect() {} }
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, ResizeObserver: NoResize,
    navigator: { userAgent: 'Mozilla/5.0 (Macintosh) @elanous/desktop/0.4.7 Chrome/138.0.7204.97 Electron/37.2.0', platform: 'MacIntel' } });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // The cells wire: CellShell's console lines to the desktop main.
  infoSpy = spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
    const text = String(args[0] ?? '');
    if (text.startsWith('elanous-cells ')) lines.push(text.slice('elanous-cells '.length));
  });
  host = document.getElementById('root')!;
  const { createRoot } = await import('react-dom/client');
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  infoSpy?.mockRestore();
  infoSpy = null;
  Object.assign(globalThis, originals);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = originals.act;
});

async function mountChatPage(): Promise<void> {
  // The person already has one terminal cell (the cells are kept per project in local storage).
  const policy = cellLayoutPolicy();
  saveCellState(window.localStorage, policy, null, openCell(defaultCellState(policy, () => 'chat-main'), { id: 'term-cell', kind: 'terminal', terminalId: 'rail-term', launcher: 'shell' }, policy));
  const client = { fetchJson: async () => ({}) } as unknown as DaemonClient;
  const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: 'conversation-1', setSessionId: () => {} };
  const router = { push: (href: string) => { pushes.push(href); }, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} } as never;
  await act(async () => root.render(
    createElement(PathnameContext.Provider, { value: '/chat/' },
      createElement(AppRouterContext.Provider, { value: router },
        createElement(DaemonContext.Provider, { value: daemon },
          createElement('nav', null, createElement(SidebarNav)),
          createElement('main', null,
            createElement(CellShell, { desktopSpaces: true, navigation: (mode) => createElement('span', null, mode), Terminal: () => null, children: createElement('p', null, 'chat') })))))));
}

const mode = () => host.querySelector('[data-desktop-space]')?.getAttribute('data-desktop-space');
const browserCell = () => host.querySelector('[data-cell-kind="browser"]');
const focusedCell = () => host.querySelector('[data-cell-focused="true"]')?.getAttribute('data-cell');
const railBrowser = () => host.querySelector<HTMLButtonElement>('[data-elanous-rail-action="browser"]');
/** The desktop main answers over the cells wire (apps/desktop/src/cell-host.ts): the browser view is open and docked. */
const mainReportsBrowserOpen = () => window.dispatchEvent(new CustomEvent('elanous:cells-native', { detail: { browser: { open: true, poppedOut: false, driving: false, title: 'Example' }, files: { open: false } } }));

test('rail «Browser» on the chat page: Chat mode → Terminal mode, one «open browser» line, then the docked browser cell takes the focus; in Terminal mode it only focuses', async () => {
  await mountChatPage();
  expect(mode()).toBe('chat');
  expect(railBrowser()).not.toBeNull();
  expect(lines.filter((line) => line === 'open browser')).toEqual([]);

  // Chat mode: the real rail button.
  await act(async () => { railBrowser()!.click(); });
  expect(pushes).toEqual([]); // already on the cells page: no navigation
  expect(mode()).toBe('terminal');
  expect(lines.filter((line) => line === 'open browser')).toEqual(['open browser']);
  expect(lines.filter((line) => line === 'hello' || line === 'open browser')).toEqual(['hello', 'open browser']); // main ignores «open» before the hello
  expect(window.sessionStorage.getItem('elanous.cells.rail-browser')).toBeNull(); // the one-shot request is taken

  await act(async () => { mainReportsBrowserOpen(); });
  expect(browserCell()).not.toBeNull();
  expect(focusedCell()).toBe('browser-main');
  expect(lines.filter((line) => line === 'open browser')).toEqual(['open browser']);

  // Terminal mode, browser docked, the focus on the terminal: the same click only focuses the browser (no mode change, no line).
  await act(async () => { window.dispatchEvent(new CustomEvent(FOCUS_CELL_EVENT, { detail: { sessionId: 'rail-term' } })); });
  expect(mode()).toBe('terminal');
  expect(focusedCell()).toBe('term-cell');
  const before = lines.length;

  await act(async () => { railBrowser()!.click(); });
  expect(mode()).toBe('terminal');
  expect(focusedCell()).toBe('browser-main');
  expect(lines.slice(before).filter((line) => line === 'open browser')).toEqual([]);
  expect(lines.filter((line) => line === 'open browser')).toEqual(['open browser']);
});
