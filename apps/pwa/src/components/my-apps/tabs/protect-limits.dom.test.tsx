import { afterEach, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DaemonContext } from '../../providers/DaemonProvider';
import { ProtectLimits } from './protect-limits';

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

test('protection shows counts and blocks the selected hash', async () => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key] });
  const hash = 'a'.repeat(64), calls: string[] = [];
  let blocked = false;
  const client = { fetchJson: async (path: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${path}`);
    if (init?.method === 'POST') { blocked = true; return { ok: true }; }
    return { refused: 940, visitors: [{ hash, refused: 940, blocked }] };
  } };
  const value = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig() {}, sessionId: '', setSessionId() {} };
  root = createRoot(dom.window.document.getElementById('root')!);
  await act(async () => { root!.render(createElement(DaemonContext.Provider, { value: value as never }, createElement(ProtectLimits, { slug: 'notes' }))); });
  expect(dom.window.document.body.textContent).toContain('Refused today: 940');
  expect(dom.window.document.body.textContent).toContain(hash);
  const button = [...dom.window.document.querySelectorAll('button')].find(item => item.textContent === 'Block for today')!;
  await act(async () => button.click());
  expect(calls).toContain(`POST /v1/my-apps/hosted%3Anotes/limits/${hash}`);
  expect(dom.window.document.body.textContent).toContain('Blocked for today');
});
