import { afterEach, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DaemonContext } from '../providers/DaemonProvider';
import { VersionPicture } from './VersionPicture';

const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event'] as const;
const saved = Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
let root: Root | undefined;
let dom: JSDOM | undefined;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined; dom?.window.close();
  for (const key of keys) { const descriptor = saved[key]; if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key]; }
});

test('hosted pictures follow the exact version and environment and disclose loading capture', async () => {
  dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key] });
  const calls: string[] = [];
  const client = { fetchJson: async (path: string) => { calls.push(path); return { image: path.includes('version=v2') ? 'AAAA' : 'BBBB', takenWhileLoading: path.includes('version=v2') }; } };
  const value = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig() {}, sessionId: '', setSessionId() {} };
  root = createRoot(dom.window.document.getElementById('root')!);
  const show = (version: string, environment: 'live' | 'simulation') => createElement(DaemonContext.Provider, { value: value as never }, createElement(VersionPicture, { id: 'hosted:notes', version, environment }));
  await act(async () => root!.render(show('v2', 'simulation')));
  expect(calls).toContain('/v1/apps/notes/version-preview?version=v2&environment=simulation');
  expect(dom.window.document.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,AAAA');
  expect(dom.window.document.querySelector('[role=status]')?.textContent).toContain('while loading');
  await act(async () => root!.render(show('v1', 'live')));
  expect(calls).toContain('/v1/apps/notes/version-preview?version=v1&environment=live');
  expect(dom.window.document.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,BBBB');
  expect(dom.window.document.querySelector('[role=status]')).toBeNull();
});
