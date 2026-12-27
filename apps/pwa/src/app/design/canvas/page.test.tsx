import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { act } from 'react';
import { parseHTML } from 'linkedom';

let query = '';
let response: Response | Promise<Response>;
const client = { fetchResponse: async () => response };
const navigation = await import('next/navigation');
const daemon = await import('@/components/providers/DaemonProvider');
const bridge = await import('@/lib/design/desktop-browser-bridge');
mock.module('next/navigation', () => ({ ...navigation, useSearchParams: () => new URLSearchParams(query) }));
mock.module('@/components/providers/DaemonProvider', () => ({ ...daemon, useDaemon: () => ({ client }) }));
mock.module('@/lib/design/desktop-browser-bridge', () => ({ ...bridge, createDesktopBrowserBridge: () => ({ dispose() {} }) }));
const { default: Page } = await import('./page');

const saved = { window: globalThis.window, document: globalThis.document, navigator: globalThis.navigator, HTMLElement: globalThis.HTMLElement, Node: globalThis.Node, act: (globalThis as any).IS_REACT_ACT_ENVIRONMENT };
let root: import('react-dom/client').Root;
let host: HTMLElement;
beforeEach(async () => {
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
  globalThis.window = window as unknown as Window & typeof globalThis;
  globalThis.document = window.document as unknown as Document;
  globalThis.navigator = window.navigator as Navigator;
  globalThis.HTMLElement = window.HTMLElement as typeof HTMLElement;
  globalThis.Node = window.Node as typeof Node;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.getElementById('root')!;
  root = (await import('react-dom/client')).createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  Object.assign(globalThis, { window: saved.window, document: saved.document, navigator: saved.navigator, HTMLElement: saved.HTMLElement, Node: saved.Node });
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = saved.act;
});
afterAll(() => {
  mock.module('next/navigation', () => navigation);
  mock.module('@/components/providers/DaemonProvider', () => daemon);
  mock.module('@/lib/design/desktop-browser-bridge', () => bridge);
});

test('canvas route explains a missing board in English', async () => {
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'en-US' });
  query = '';
  await act(async () => { root.render(<Page />); });
  expect(host.querySelector('[data-el="design.canvas.load-failed"]')?.textContent).toBe('No board was specified (?board=<id>).');
});

test('canvas route reports a load failure and retains the board link', async () => {
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'en-US' });
  query = 'board=missing';
  response = Response.json({ ok: false, reason: 'not-found' }, { status: 404 });
  await act(async () => { root.render(<Page />); });
  expect(host.querySelector('[data-el="design.canvas.load-failed"]')?.textContent).toContain('Could not open the board (not-found).');
  expect(host.querySelector('[data-el="design.canvas.back"]')?.textContent).toContain('Board');
});

test('Korean canvas route retains its localized missing-board message', async () => {
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'ko-KR' });
  query = '';
  await act(async () => { root.render(<Page />); });
  expect(host.querySelector('[data-el="design.canvas.load-failed"]')?.textContent).toContain('열 보드가 없습니다');
});

test('canvas route shows an English loading state while the request is pending', async () => {
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'en-US' });
  query = 'board=pending';
  response = new Promise<Response>(() => {});
  await act(async () => { root.render(<Page />); });
  expect(host.textContent).toContain('Loading canvas…');
  expect(host.textContent).not.toMatch(/[가-힣]/u);
});
