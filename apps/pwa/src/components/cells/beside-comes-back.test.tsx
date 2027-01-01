// BROWSER-BESIDE-COMES-BACK — in the desktop app's Simple view the browser stands beside the terminals; a visit to a page of its own
// (Design) takes the cells page away. On the way back the browser stands there again, and one the person closed stays closed.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, createElement } from 'react';
import { parseHTML } from 'linkedom';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import type { DaemonClient } from '@/lib/daemon-client';
import { DESKTOP_SIDE_EVENT } from '@/lib/desktop-sides';
import { DESKTOP_VIEW_STORAGE_KEY } from '@/lib/desktop-view';
import { CellShell } from './CellShell';

const names = ['window', 'document', 'HTMLElement', 'Node', 'Event', 'CustomEvent', 'navigator', 'ResizeObserver', 'IS_REACT_ACT_ENVIRONMENT'] as const;
const world = globalThis as unknown as Record<string, unknown>;
const before = Object.fromEntries(names.map((name) => [name, world[name]]));
const store = () => { const memory = new Map<string, string>(); return { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => { memory.set(k, v); }, removeItem: (k: string) => { memory.delete(k); } }; };
let root: import('react-dom/client').Root | null = null;
let lines: string[];
const info = console.info;

beforeEach(() => {
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  Object.assign(window, { localStorage: store(), sessionStorage: store(), innerWidth: 1440, history: { replaceState() {}, state: null },
    location: { search: '?mode=terminal', href: 'https://app.elanous.local/app/chat/?mode=terminal', origin: 'https://app.elanous.local', pathname: '/app/chat/' } });
  window.HTMLElement.prototype.getBoundingClientRect = () => ({ x: 900, y: 400, width: 500, height: 380 }) as DOMRect;
  class NoResize { observe() {} disconnect() {} }
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, ResizeObserver: NoResize,
    navigator: { userAgent: 'Electron Mac', platform: 'MacIntel' }, IS_REACT_ACT_ENVIRONMENT: true });
  window.localStorage.setItem(DESKTOP_VIEW_STORAGE_KEY, 'simple');
  lines = [];
  console.info = (...args: unknown[]) => { const line = String(args[0]); if (line.startsWith('[desktop-mode-panel]')) lines.push(line.slice('[desktop-mode-panel] '.length)); };
});
afterEach(async () => { await leave(); console.info = info; Object.assign(globalThis, before); });

/** The cells page is shown; what the desktop was told on the way is in `lines`. */
async function enter() {
  lines.length = 0;
  const { createRoot } = await import('react-dom/client');
  root = createRoot(document.getElementById('root')!);
  const client = { fetchJson: async () => ({}) } as unknown as DaemonClient;
  const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: 'conversation-1', setSessionId: () => {} };
  await act(async () => root!.render(createElement(DaemonContext.Provider, { value: daemon }, createElement(CellShell, { desktopSpaces: true, Terminal: () => null, children: createElement('p', null, 'chat') }))));
}
/** Another page (Design) takes its place. */
async function leave() { const open = root; root = null; if (open) await act(async () => open.unmount()); }
const side = (shown: boolean) => act(async () => { window.dispatchEvent(new window.CustomEvent(DESKTOP_SIDE_EVENT, { detail: { side: 'right', shown } })); });
const DOCKED = '900,400,500,380';

test('the browser beside the terminals stands there again after a visit to Design', async () => {
  await enter();
  expect(lines).toEqual(['hidden']); // Simple view starts without a right side
  await side(true);
  expect(lines.at(-1)).toBe(DOCKED);
  await leave();
  await enter();
  expect(lines).toEqual([DOCKED]); // back at its place at once, and never «hidden» on the way
});

test('a side the person closed stays closed after the visit, and a new start of the app begins without it', async () => {
  await enter();
  await side(true);
  await side(false);
  await leave();
  await enter();
  expect(lines).toEqual(['hidden']);
  await side(true);
  await leave();
  Object.assign(window, { sessionStorage: store() });
  await enter();
  expect(lines).toEqual(['hidden']);
});
