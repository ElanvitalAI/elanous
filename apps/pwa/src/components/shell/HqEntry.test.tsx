import { afterEach, expect, test } from 'bun:test';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { HqEntry } from './HqEntry';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const NAMES = ['window', 'localStorage', 'fetch'] as const, before = NAMES.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
let tree: ReactTestRenderer | undefined;
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount()); tree = undefined;
  NAMES.forEach((name, at) => { if (before[at]) Object.defineProperty(globalThis, name, before[at]!); else delete (globalThis as Record<string, unknown>)[name]; });
});

// HQ-FROM-A-TABLET: the key had arrived, the line broke on the step into the headquarters, and the page said «opening» for good (12-25, lap 1408).
test('the step into the headquarters is lost: the person gets the button, and nothing is asked or opened again by itself', async () => {
  const kept = new Map<string, string>(), went: string[] = []; let asked = 0;
  const localStorage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } };
  const location = { hash: `#ticket=hqt_${'a'.repeat(24)}`, pathname: '/app/hq/', search: '', origin: 'https://hq.test', replace: (to: string) => { went.push(to); } };
  const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { configurable: true, value });
  put('localStorage', localStorage); put('window', Object.assign(new EventTarget(), { localStorage, location, history: { replaceState: () => { location.hash = ''; } } }));
  put('fetch', async () => { asked++; return Response.json({ token: 'elt_made-up' }); });
  await act(async () => { tree = create(createElement(HqEntry, { stepLimitMs: 40 })); });
  const state = () => tree!.root.findByType('main').props['data-elanous-hq-entry'];
  expect(went).toEqual(['/app/']); expect(state()).toBe('opening');
  await act(async () => { await new Promise((done) => setTimeout(done, 80)); }); // longer than the limit above
  expect(state()).toBe('in'); expect(tree!.root.findAllByType('a').map((link) => link.props.href)).toEqual(['/app/']);
  expect(went).toHaveLength(1); expect(asked).toBe(1);
  // Sent here by the outside address on a device that came in before: no button in between.
  await act(async () => tree!.unmount()); location.hash = '#in';
  await act(async () => { tree = create(createElement(HqEntry, { stepLimitMs: 40 })); });
  expect(went).toEqual(['/app/', '/app/']);
});

test('the first time from the outside address: it hears once that this road is open, and only from a headquarters that let the browser in', async () => {
  const kept = new Map<string, string>(), went: string[] = [];
  const localStorage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } };
  const location = { hash: '#go', pathname: '/app/hq/', search: '', origin: 'https://hq.test', replace: (to: string) => { went.push(to); } };
  const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { configurable: true, value });
  put('localStorage', localStorage); put('window', Object.assign(new EventTarget(), { localStorage, location, history: { replaceState: () => { location.hash = ''; } } }));
  const { HqEntry: fresh } = await import('./HqEntry?first' as './HqEntry') as typeof import('./HqEntry');
  put('fetch', async () => Response.json({ token: 'elt_made-up', door: 'https://hq.example.app' }));
  await act(async () => { tree = create(createElement(fresh, { stepLimitMs: 40 })); });
  expect(went).toEqual(['https://hq.example.app/#near']);
  const { HqEntry: unknown } = await import('./HqEntry?second' as './HqEntry') as typeof import('./HqEntry');
  await act(async () => tree!.unmount()); location.hash = '#go'; kept.clear(); put('fetch', async () => Response.json({ error: 'device-not-approved' }, { status: 403 }));
  await act(async () => { tree = create(createElement(unknown, { stepLimitMs: 40 })); });
  expect(went).toHaveLength(1); expect(tree!.root.findByType('main').props['data-elanous-hq-entry']).toBe('device');
});
