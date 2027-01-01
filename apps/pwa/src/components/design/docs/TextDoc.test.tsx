// DESIGN-DOC-TEXT — after saving, the text in the window is the one in the file, also when the program wrote another state line than was sent;
// a text that was not saved because of its state lines says so.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { parseHTML } from 'linkedom';
import type { DocsClient, DocWrite } from '@/lib/design/design-docs-client';
import { DocBarPlace } from '@/lib/design/doc-bar';
import TextDoc from './TextDoc';

const names = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'localStorage', 'IS_REACT_ACT_ENVIRONMENT'] as const;
const saved = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
const g = globalThis as Record<string, unknown>;
const set = (name: string, value: unknown): void => { Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); };
let root: import('react-dom/client').Root;

beforeEach(async () => {
  const { window } = parseHTML('<!doctype html><html><body><div id="bar"></div><div id="root"></div></body></html>');
  Object.defineProperty(window, 'location', { value: { href: 'http://here.test/app/design/docs/', search: '' }, configurable: true });
  for (const name of ['document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) set(name, window[name]);
  const store = new Map<string, string>();
  set('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } });
  set('window', window); set('IS_REACT_ACT_ENVIRONMENT', true);
  const { createRoot } = await import('react-dom/client');
  root = createRoot(window.document.getElementById('root') as unknown as HTMLElement);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  for (const [name, was] of saved) { if (was) Object.defineProperty(globalThis, name, was); else delete g[name]; }
});

const settle = async (): Promise<void> => { for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((done) => setTimeout(done, 0)); }); };
const one = (name: string): Element => document.querySelector(`[data-el="${name}"]`)!;
const props = (name: string): Record<string, (event?: unknown) => void> => { const el = one(name) as unknown as Record<string, never>; return el[Object.keys(el).find((key) => key.startsWith('__reactProps'))!]!; };
const shown = (): unknown => (props('design.docs.textarea') as unknown as { value: string }).value;
const type = async (text: string): Promise<void> => { await act(async () => { props('design.docs.textarea').onChange!({ target: { value: text } }); }); };
const press = async (): Promise<void> => { await act(async () => { props('design.docs.save').onClick!(); }); await settle(); };

async function open(text: string, write: (sent: { text: string; version: string }) => DocWrite | Promise<DocWrite>): Promise<void> {
  const client = { fetchResponse: async (_: string, init?: RequestInit) => Response.json(init?.method === 'PUT'
    ? await write(JSON.parse(String(init.body)) as { text: string; version: string }) : { ok: true, path: 'docs/a.mmd', kind: 'mermaid', text, version: 'v1' }) } as DocsClient;
  await act(async () => { root.render(<DocBarPlace.Provider value={document.getElementById('bar')}><TextDoc client={client} path="docs/a.mmd" onDirty={() => {}} onOpen={() => {}} /></DocBarPlace.Provider>); });
  await settle();
}

test('a state line that the program changed while saving is kept by the next save', async () => {
  const sent: { text: string; version: string }[] = [];
  await open('status: approved\nA', (one) => { sent.push(one); return { ok: true, version: `v${sent.length + 1}`, text: one.text.replace('approved', 'review') }; });
  await type('status: approved\nAB');
  await press();
  expect(shown()).toBe('status: review\nAB');
  expect(one('design.docs.save')).toBeNull();
  await type(`${String(shown())}C`);
  await press();
  expect(sent.at(-1)).toEqual({ text: 'status: review\nABC', version: 'v2' });
});

test('words typed while it is saved stay, and are still not saved', async () => {
  let answer: (done: DocWrite) => void = () => {};
  await open('status: approved\nA', () => new Promise<DocWrite>((done) => { answer = done; }));
  await type('status: approved\nAB');
  await press();
  await type('status: approved\nABC');
  await act(async () => { answer({ ok: true, version: 'v2', text: 'status: review\nAB' }); });
  await settle();
  expect(shown()).toBe('status: approved\nABC');
  expect(one('design.docs.save')).not.toBeNull();
});

test('a text that was not saved because of its state lines says why', async () => {
  await open('A', () => ({ ok: false, reason: 'invalid-state-metadata' }));
  await type('AB');
  await press();
  expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/lines at the top|맨 위의 정보 줄/u);
  expect(shown()).toBe('AB');
});
