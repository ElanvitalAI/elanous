import { afterEach, expect, test } from 'bun:test';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { HqPhoneQr } from './HqPhoneQr';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const NAMES = ['window', 'localStorage', 'fetch'] as const, before = NAMES.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
let tree: ReactTestRenderer | undefined;
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount()); tree = undefined;
  NAMES.forEach((name, at) => { if (before[at]) Object.defineProperty(globalThis, name, before[at]!); else delete (globalThis as Record<string, unknown>)[name]; });
});
const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { configurable: true, value });
const later = (ms: number) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });

test('a new computer shows the QR and the number, waits for the finger, and goes in once; an old QR is shown anew only by a press', async () => {
  const kept = new Map<string, string>(), localStorage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } };
  put('localStorage', localStorage); put('window', Object.assign(new EventTarget(), { localStorage, location: { origin: 'https://hq.test' } }));
  let asks = 0, entered = 0; const answers = [Response.json({ waiting: true }, { status: 202 }), Response.json({ error: 'asking-over' }, { status: 410 }), Response.json({ token: 'elt_made-up' })];
  put('fetch', async (_to: string, init: { body: string }) => (JSON.parse(init.body).ask ? (asks++, Response.json({ link: `https://hq.example.app/#let=hql_${'a'.repeat(43)}`, number: '482', until: Date.now() + 9e5 })) : answers.shift()!));
  const onIn = () => { entered++; };
  await act(async () => { tree = create(createElement(HqPhoneQr, { onIn, everyMs: 10 })); }); await later(5);
  expect(tree!.root.findByType('img').props.src).toStartWith('data:image/png'); expect(tree!.root.findByType('strong').children).toEqual(['482']);
  await later(60); expect(tree!.root.findAllByType('img')).toHaveLength(0); expect(asks).toBe(1); expect(entered).toBe(0);
  await act(async () => tree!.root.findByType('button').props.onClick()); await later(60);
  expect(asks).toBe(2); expect(entered).toBe(1);
});
