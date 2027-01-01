// CHATS-LAST-CHAT-OPENS — two pages of one browser: one opens with a chat, and the other follows what a person chooses there, not the opening.
import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { loadSessionId, rememberSessionId } from '@/lib/daemon-session';
import { DaemonProvider, useDaemon } from './DaemonProvider';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const KEYS = ['window', 'localStorage', 'sessionStorage', 'fetch'] as const;
const had = KEYS.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
let tree: ReactTestRenderer | undefined;
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = undefined;
  for (const [key, was] of had) if (was) Object.defineProperty(globalThis, key, was); else Reflect.deleteProperty(globalThis, key);
});

test('start in one chat, choose another, choose the first again: the other page follows both choices, and never the opening', async () => {
  const kept = new Map([['elanous.daemon.sessionId', 'reads']]), page = Object.assign(new EventTarget(), { location: { search: '', pathname: '/app/settings/', hash: '', origin: 'http://localhost', href: 'http://localhost/app/settings/', protocol: 'http:', host: 'localhost' } });
  // As a browser does it: a changed value is told to the other pages, after the write.
  const told: Array<[string, string]> = [];
  const storage = { getItem: (key: string) => kept.get(key) ?? null, removeItem: (key: string) => { kept.delete(key); }, setItem: (key: string, value: string) => { if (kept.get(key) !== value) told.push([key, value]); kept.set(key, value); } };
  const define = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  define('localStorage', storage); define('sessionStorage', { getItem: () => null, setItem: () => {} }); define('window', Object.assign(page, { localStorage: storage, sessionStorage: globalThis.sessionStorage }));
  define('fetch', async () => { throw new Error('offline'); });
  const deliver = () => act(async () => { for (const [key, newValue] of told.splice(0)) page.dispatchEvent(Object.assign(new Event('storage'), { key, newValue })); });
  let other = ''; const Other = () => { other = useDaemon().sessionId; return null; };
  await act(async () => { tree = create(<DaemonProvider><Other /></DaemonProvider>); });
  expect(other).toBe('reads'); told.length = 0;

  rememberSessionId('A', true); await deliver(); expect(other).toBe('reads');
  rememberSessionId('B'); await deliver(); expect(other).toBe('B');
  rememberSessionId('A'); await deliver(); expect(other).toBe('A');
  // The same when the choice comes by a link.
  rememberSessionId('C', true); await deliver(); expect(other).toBe('A');
  for (const id of ['B', 'C']) { page.location.search = `?session=${id}`; expect(loadSessionId()).toBe(id); page.location.search = ''; await deliver(); expect(other).toBe(id); }
});
