// DESIGN-DOC-CANVAS — a card whose first reading fails (the line breaks, or the service is busy) is not left at its name: the next look fills it.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { parseHTML } from 'linkedom';
import type { DocsClient } from '@/lib/design/design-docs-client';
import { CanvasCard } from './CanvasCard';

const names = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'IntersectionObserver', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'IS_REACT_ACT_ENVIRONMENT'] as const;
const saved = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
const g = globalThis as Record<string, unknown>;
const set = (name: string, value: unknown): void => { Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); };
const wait = globalThis.setTimeout, stop = globalThis.clearTimeout;
const waits = new Map<object, { readonly run: () => void; readonly again: boolean }>();
let root: import('react-dom/client').Root;

beforeEach(async () => {
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  Object.defineProperty(window, 'location', { value: { href: 'http://here.test/app/design/docs/', search: '' }, configurable: true });
  Object.defineProperty(window.document, 'visibilityState', { value: 'visible', configurable: true });
  for (const name of ['document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) set(name, window[name]);
  set('window', window); set('IS_REACT_ACT_ENVIRONMENT', true); set('IntersectionObserver', undefined);
  // The waits between two looks (a second and more) end when the test says so.
  waits.clear();
  set('setTimeout', (run: () => void, ms = 0) => { if (ms < 1000) return wait(run, ms); const id = {}; waits.set(id, { run, again: false }); return id; });
  set('setInterval', (run: () => void) => { const id = {}; waits.set(id, { run, again: true }); return id; });
  for (const name of ['clearTimeout', 'clearInterval']) set(name, (id: object) => { if (!waits.delete(id)) stop(id as never); });
  const { createRoot } = await import('react-dom/client');
  root = createRoot(window.document.getElementById('root') as unknown as HTMLElement);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  for (const [name, was] of saved) { if (was) Object.defineProperty(globalThis, name, was); else delete g[name]; }
});

const settle = async (): Promise<void> => { for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((done) => wait(done, 5)); }); };
const nextLook = async (): Promise<void> => {
  for (const [id, one] of [...waits]) { if (!one.again) waits.delete(id); one.run(); }
  await settle();
};
const json = (value: unknown): Response => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });

for (const [how, fail] of [
  ['the line breaks', () => { throw new TypeError('Failed to fetch'); }],
  ['the service answers 503', () => new Response('busy', { status: 503 })],
] as const) test(`the first reading fails, the next look fills the card: ${how}`, async () => {
  let readings = 0;
  const client = { async fetchResponse(where: string, init?: RequestInit) {
    if (init?.method === 'POST') return json({ ok: true, versions: [{ path: 'docs/a.md', version: '1' }] });
    readings += 1;
    return readings === 1 ? fail() : json({ ok: true, path: 'docs/a.md', kind: 'markdown', text: '# 예약 화면', version: '1' });
  } } as unknown as DocsClient;
  await act(async () => { root.render(<CanvasCard client={client} path="docs/a.md" />); });
  await settle();
  expect(readings).toBe(1);
  expect(document.body.textContent).not.toContain('예약 화면');
  await nextLook();
  expect(readings).toBe(2);
  expect(document.body.textContent).toContain('예약 화면');
});
