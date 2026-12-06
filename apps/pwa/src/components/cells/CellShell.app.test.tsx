// DESKTOP-APPS-FIND-RUN — the real chat-page cell host (CellShell) takes the Apps screen's open request and shows the app in
// a sandboxed frame with only the devices the person allowed; a second request for the same app reuses its cell.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, createElement } from 'react';
import { parseHTML } from 'linkedom';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import type { DaemonClient } from '@/lib/daemon-client';
import { cellLayoutPolicy, requestOpenApp } from '@/lib/cell-layout';
import { CellShell } from './CellShell';

const originals = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement, Node: globalThis.Node, Event: globalThis.Event,
  CustomEvent: globalThis.CustomEvent, navigator: globalThis.navigator, ResizeObserver: (globalThis as { ResizeObserver?: unknown }).ResizeObserver, act: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT };
let root: import('react-dom/client').Root;
let host: HTMLElement;
const memory = new Map<string, string>();
const storage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => { memory.set(k, v); }, removeItem: (k: string) => { memory.delete(k); } };

beforeEach(async () => {
  memory.clear();
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  Object.assign(window, { localStorage: storage, innerWidth: 1440, location: { search: '', origin: 'https://app.elanous.local', pathname: '/app/chat/' } });
  class NoResize { observe() {} disconnect() {} }
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, ResizeObserver: NoResize });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.getElementById('root')!;
  const { createRoot } = await import('react-dom/client');
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  Object.assign(globalThis, originals);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = originals.act;
});

async function mount() {
  const client = { fetchJson: async () => ({}) } as unknown as DaemonClient;
  const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: '', setSessionId: () => {} };
  await act(async () => root.render(createElement(DaemonContext.Provider, { value: daemon },
    createElement(CellShell, { Terminal: () => null, children: createElement('p', null, 'chat') }))));
}

test('the chat page opens the requested app in a sandboxed cell: camera on, microphone off, its own origin', async () => {
  Object.assign(globalThis, { navigator: { userAgent: 'Mozilla/5.0 Electron/45.6.1' } });
  requestOpenApp(storage, cellLayoutPolicy(), null, { id: 'photo-booth', name: 'Photo Booth', entry: 'https://photo-booth--kd.elanous.app/', allow: ['camera'] });
  await mount();
  const frames = host.querySelectorAll('iframe[data-elanous-app-cell="photo-booth"]');
  expect(frames.length).toBe(1);
  const frame = frames[0]!;
  expect([frame.getAttribute('src'), frame.getAttribute('allow'), frame.getAttribute('sandbox')?.split(' ').includes('allow-same-origin')])
    .toEqual(['https://photo-booth--kd.elanous.app/', "camera; microphone 'none'", true]);
  expect(frame.getAttribute('name')).toBe('elanous-app:photo-booth');
  expect(frame.getAttribute('sandbox')?.split(' ').some((f) => f.startsWith('allow-top-navigation') || f === 'allow-popups-to-escape-sandbox')).toBe(false);
  expect(host.textContent).toContain('chat');
});

test('in a browser tab (no desktop frame guard) the app is never framed: it opens in its own tab (top level · its camera works)', async () => {
  Object.assign(globalThis, { navigator: { userAgent: 'Mozilla/5.0 Chrome/131' } });
  requestOpenApp(storage, cellLayoutPolicy(), null, { id: 'photo-booth', name: 'Photo Booth', entry: 'https://photo-booth--kd.elanous.app/', allow: ['camera'] });
  await mount();
  expect(host.querySelector('iframe[data-elanous-app-cell]')).toBeNull();
  const link = host.querySelector('[data-elanous-app-outside] a');
  expect([link?.getAttribute('href'), link?.getAttribute('target'), link?.getAttribute('rel')]).toEqual(['https://photo-booth--kd.elanous.app/', '_blank', 'noopener noreferrer']);
});

test('an app on the page origin runs without allow-same-origin', async () => {
  Object.assign(globalThis, { navigator: { userAgent: 'Mozilla/5.0 Electron/45.6.1' } });
  requestOpenApp(storage, cellLayoutPolicy(), null, { id: 'inside', name: 'Inside', entry: 'https://app.elanous.local/x/', allow: [] });
  await mount();
  const frame = host.querySelector('iframe[data-elanous-app-cell="inside"]');
  expect([frame?.getAttribute('allow'), frame?.getAttribute('sandbox')?.split(' ').includes('allow-same-origin')]).toEqual(["camera 'none'; microphone 'none'", false]);
});
