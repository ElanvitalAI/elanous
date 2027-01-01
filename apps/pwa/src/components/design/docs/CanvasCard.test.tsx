// DESIGN-DOC-CANVAS — what 30 cards of a map cost while the page is only looked at: one small question for all of them at a time, and a document
// comes again only when it changed. Each card brought its whole document every two seconds (01-01), also over the relay of a member.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { parseHTML } from 'linkedom';
import type { DocsClient } from '@/lib/design/design-docs-client';
import { CanvasCard } from './CanvasCard';

const names = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'IntersectionObserver', 'setTimeout', 'clearTimeout', 'IS_REACT_ACT_ENVIRONMENT'] as const;
const saved = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
const g = globalThis as Record<string, unknown>;
const set = (name: string, value: unknown): void => { Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); };
const realWait = globalThis.setTimeout, realStop = globalThis.clearTimeout;
const SECOND = 1000, LOOKED = 20 * SECOND, CARDS = 30, TEXT = '가'.repeat(5000);

let root: import('react-dom/client').Root, now: number, sight: string, asked: string[], bytes: number, files: Map<string, { text: string; version: number }>;
const waits = new Map<object, { at: number; run: () => void }>();

beforeEach(async () => {
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  Object.defineProperty(window, 'location', { value: { href: 'http://here.test/app/design/docs/', search: '' }, configurable: true });
  sight = 'visible';
  Object.defineProperty(window.document, 'visibilityState', { get: () => sight, configurable: true });
  for (const name of ['document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) set(name, window[name]);
  set('window', window); set('IS_REACT_ACT_ENVIRONMENT', true); set('IntersectionObserver', undefined);
  // Waits of a second and more go by the test's own clock.
  now = 0; waits.clear(); asked = []; bytes = 0;
  set('setTimeout', (run: () => void, ms = 0) => { if (ms < SECOND) return realWait(run, ms); const id = {}; waits.set(id, { at: now + ms, run }); return id; });
  set('clearTimeout', (id: object) => { if (!waits.delete(id)) realStop(id as never); });
  files = new Map(Array.from({ length: CARDS }, (_, i) => [`docs/${i}.${i ? 'md' : 'mmd'}`, { text: i ? `# 문서 ${i}\n${TEXT}` : `graph TD\n${TEXT}`, version: 1 }]));
  const { createRoot } = await import('react-dom/client');
  root = createRoot(window.document.getElementById('root') as unknown as HTMLElement);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  expect(waits.size).toBe(0);
  for (const [name, was] of saved) { if (was) Object.defineProperty(globalThis, name, was); else delete g[name]; }
});

const client = (lookOnly = false): DocsClient => ({ lookOnly, async fetchResponse(where, init) {
  const url = new URL(where, 'http://here.test'), path = url.searchParams.get('path');
  let answer: unknown;
  if (path) { asked.push(path); const file = files.get(path)!; answer = { ok: true, path, kind: path.endsWith('.md') ? 'markdown' : 'mermaid', text: file.text, version: String(file.version) }; }
  else if (init?.method === 'POST') {
    if (lookOnly) throw new Error('a link that only looks is refused');
    asked.push('versions');
    answer = { ok: true, versions: (JSON.parse(String(init.body)) as { paths: string[] }).paths.map((one) => ({ path: one, version: String(files.get(one)!.version) })) };
  } else { asked.push('list'); answer = { ok: true, folder: '', files: [...files].map(([one, file]) => ({ path: one, bytes: file.text.length, changedAt: String(file.version) })) }; }
  const text = JSON.stringify(answer);
  bytes += Buffer.byteLength(text);
  return new Response(text, { headers: { 'content-type': 'application/json' } });
} }) as DocsClient;
const settle = async (): Promise<void> => { for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((done) => realWait(done, 5)); }); };
const pass = async (ms: number): Promise<void> => {
  for (const end = now + ms; ;) {
    const next = [...waits].filter(([, one]) => one.at <= end).sort(([, a], [, b]) => a.at - b.at)[0];
    if (!next) { now = end; return; }
    now = next[1].at;
    for (const [id, one] of [...waits]) if (one.at <= now) { waits.delete(id); one.run(); }
    await settle();
  }
};
const show = async (of: DocsClient): Promise<void> => { await act(async () => { root.render(<>{[...files.keys()].map((path) => <CanvasCard key={path} client={of} path={path} />)}</>); }); await settle(); };
const count = () => { const questions = asked.filter((one) => one === 'versions' || one === 'list').length; return { questions, documents: asked.length - questions }; };

test('30 cards, 20 seconds: each document once and one question for all every five seconds, also with a diagram that cannot be drawn', async () => {
  await show(client());
  const first = bytes;
  await pass(LOOKED);
  expect({ ...count(), later: Math.round((bytes - first) / 1024) }).toEqual({ questions: 5, documents: CARDS, later: 4 });
});

test('a changed document is read again, and only that one', async () => {
  await show(client());
  files.set('docs/3.md', { text: '# 새 제목', version: 2 });
  await pass(LOOKED);
  expect(asked.slice(asked.indexOf('docs/29.md') + 1).filter((one) => one !== 'versions')).toEqual(['docs/3.md']);
  expect(document.body.textContent).toContain('새 제목');
});

test('nothing is asked while the page is hidden; seen again, it asks at once', async () => {
  await show(client());
  const before = asked.length;
  sight = 'hidden'; document.dispatchEvent(new Event('visibilitychange'));
  await pass(LOOKED);
  expect(asked.length).toBe(before);
  sight = 'visible'; document.dispatchEvent(new Event('visibilitychange'));
  await settle();
  expect(asked.slice(before)).toEqual(['versions']);
});

test('a page that only looks asks for the list, every half minute', async () => {
  await show(client(true));
  await pass(LOOKED);
  expect(count()).toEqual({ questions: 1, documents: CARDS });
  files.set('docs/3.md', { text: '# 새 제목', version: 2 });
  await pass(LOOKED);
  expect(count()).toEqual({ questions: 2, documents: CARDS + 1 });
});
