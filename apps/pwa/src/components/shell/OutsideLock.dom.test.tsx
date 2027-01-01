import { afterEach, beforeEach, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, createElement, useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { IDLE_MS, lockOutside, outsideLock, resetOutsideLockForTests, watchPerson } from '@/lib/outside-lock';
import type { ChatMessage } from '@/lib/chat-message-types';
import type { DaemonClient } from '@/lib/daemon-client';
import { useChatAfterLock } from '@/lib/use-chat-after-lock';
import { OutsideLock } from './OutsideLock';

const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'MutationObserver', 'localStorage', 'sessionStorage', 'fetch'] as const;
const saved = Object.fromEntries(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
let root: Root | undefined, dom: JSDOM, step = 'open', same = true, asked: string[] = [], anew = 0;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const put = (key: string, value: unknown): void => { Object.defineProperty(globalThis, key, { configurable: true, writable: true, value }); };

beforeEach(() => {
  step = 'open'; same = true; asked = []; anew = 0; resetOutsideLockForTests();
  dom = new JSDOM('<!doctype html><title>elanous</title><div id="root"></div>', { url: 'https://hq.example.app/app/chat/', pretendToBeVisual: true });
  for (const key of keys) if (key !== 'fetch') put(key, key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key]);
  put('fetch', async (path: string) => {
    asked.push(path);
    if (path === '/door/state') return Response.json({ step });
    if (path === '/door/ask') return Response.json({ ok: true, question: 'cQ', host: 'hq.example.app', keys: ['aw'] });
    if (path === '/door/finger') { step = 'open'; return Response.json({ ok: true, same }); }
    return Response.json({ ok: true });
  });
  const bytes = new Uint8Array([1]).buffer;
  Object.defineProperty(dom.window.navigator, 'credentials', { configurable: true, value: { get: async () => ({ id: 'aw', response: { clientDataJSON: bytes, authenticatorData: bytes, signature: bytes } }) } });
});
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined; resetOutsideLockForTests(); dom.window.close();
  for (const key of keys) { const had = saved[key]; if (had) Object.defineProperty(globalThis, key, had); else delete (globalThis as Record<string, unknown>)[key]; }
});
function Chat({ menu = false }: { menu?: boolean }) {
  const [count, setCount] = useState(0);
  return <><h1>The plan for March</h1><textarea aria-label="Write" /><button id="more" onClick={() => setCount((now) => now + 1)}>read {count}</button>
    {menu && createPortal(<div role="menu">Delete «The plan for March»</div>, document.body)}</>;
}
const show = async (menu = false): Promise<Document> => { root = createRoot(document.getElementById('root')!); await act(async () => { root!.render(createElement(OutsideLock, null, createElement(Chat, { menu }))); }); return document; };
/** Every word that stands in the page: text, what is in a field, names for a screen reader, the title. */
const words = (page: Document): string => [page.title, page.body.textContent, ...[...page.querySelectorAll('*')].flatMap((one) => [(one as HTMLInputElement).value, ...[...one.attributes].map((a) => a.value)])].join(' ');
const press = (what: string): Promise<void> => act(async () => { (document.querySelector(what) as HTMLElement).click(); await new Promise((done) => setTimeout(done, 5)); });

test('locked, nothing of the headquarters is in the document; the same finger brings everything back as it was', async () => {
  const page = await show(); await press('#more'); page.querySelector('textarea')!.value = 'words nobody has sent';
  expect(words(page)).toContain('The plan for March');
  await act(async () => { lockOutside('finger'); });
  for (const no of ['plan', 'March', 'nobody has sent', 'read 1', 'Write']) expect(words(page)).not.toContain(no);
  expect(page.querySelector('textarea')).toBeNull(); expect(page.querySelector('[role="alertdialog"]')).not.toBeNull();
  await press('[data-el="outside.finger"]');
  expect(page.querySelector('[role="alertdialog"]')).toBeNull(); expect(page.querySelector('textarea')!.value).toBe('words nobody has sent'); expect(page.querySelector('#more')!.textContent).toBe('read 1');
  await press('#more'); expect(page.querySelector('#more')!.textContent).toBe('read 2');
});
test('a window that hangs over the page is gone as well, and comes back; one that closes meanwhile stays closed', async () => {
  const page = await show(true); expect(words(page)).toContain('Delete «The plan'); const menu = page.querySelector('[role="menu"]');
  await act(async () => { lockOutside('finger'); }); expect(words(page)).not.toContain('March');
  await act(async () => { const late = page.createElement('p'); late.textContent = 'a late word of March'; page.body.append(late); await new Promise((done) => setTimeout(done, 5)); }); expect(words(page)).not.toContain('March');
  await press('[data-el="outside.finger"]'); expect(page.querySelector('[role="menu"]')).toBe(menu); expect(words(page)).toContain('a late word of March');
  await act(async () => { lockOutside('finger'); }); await act(async () => { root!.render(createElement(OutsideLock, null, createElement(Chat, {}))); });
  await press('[data-el="outside.finger"]'); expect(page.querySelector('[role="menu"]')).toBeNull(); expect(words(page)).toContain('The plan for March');
});
test('a session that was ended: the page forgets, and only the sign-in is offered', async () => {
  const page = await show(); page.querySelector('textarea')!.value = 'words nobody has sent'; window.localStorage.setItem('draft', 'words'); step = 'sign-in';
  await act(async () => { dom.window.dispatchEvent(new dom.window.Event('focus')); await new Promise((done) => setTimeout(done, 5)); });
  expect(outsideLock.get()).toBe('sign-in'); expect(words(page)).not.toContain('March'); expect(page.querySelector('[data-el="outside.sign-in"]')!.getAttribute('href')).toBe('/'); expect(window.localStorage.length).toBe(0);
});
test('left for another page and found again with «Back»: empty at once, and shown only when the door still says open', async () => {
  const page = await show(), go = (name: string) => act(async () => { const event = new dom.window.Event(name); Object.defineProperty(event, 'persisted', { value: true }); dom.window.dispatchEvent(event); await new Promise((done) => setTimeout(done, 5)); });
  await go('pagehide'); expect(words(page)).not.toContain('March'); await go('pageshow'); expect(words(page)).toContain('March');
  await go('pagehide'); step = 'finger'; await go('pageshow'); expect(words(page)).not.toContain('March'); expect(outsideLock.get()).toBe('finger');
});
test('an empty chair locks by itself, and a late press does not count; who presses in time is told to the door once a minute', () => {
  let at = 1_000_000; const stop = watchPerson(() => {}, () => {}, () => at), key = (): void => { dom.window.dispatchEvent(new dom.window.Event('keydown')); };
  key(); key(); at += 30_000; key(); expect(asked.filter((one) => one === '/door/here')).toHaveLength(1); at += 40_000; key(); expect(asked.filter((one) => one === '/door/here')).toHaveLength(2);
  at += IDLE_MS; key(); expect(outsideLock.get()).toBe('finger'); expect(asked.filter((one) => one === '/door/here')).toHaveLength(2); expect(asked.filter((one) => one === '/door/lock')).toHaveLength(1); stop();
});
test('without a line the page stays locked and tells the door as soon as it can', async () => {
  let at = 1_000_000; const line = globalThis.fetch, stop = watchPerson(() => {}, () => {}, () => at), look = async (): Promise<void> => { dom.window.dispatchEvent(new dom.window.Event('focus')); await new Promise((done) => setTimeout(done, 5)); };
  put('fetch', async (path: string) => { asked.push(path); throw new TypeError('no line'); });
  at += IDLE_MS; await look(); expect(outsideLock.get()).toBe('finger'); await look(); const told = (): number => asked.filter((one) => one === '/door/lock').length; expect(told()).toBe(2);
  put('fetch', line); await look(); expect(told()).toBe(3); await look(); expect(told()).toBe(3); expect(outsideLock.get()).toBe('finger'); stop();
});
test('who works in another tab of the same sign-in is here too', async () => {
  let at = 1_000_000; const stop = watchPerson(() => {}, () => {}, () => at), other = new BroadcastChannel('elanous-hq-door');
  at += IDLE_MS - 1; other.postMessage('here'); await new Promise((done) => setTimeout(done, 20)); at += IDLE_MS - 1; dom.window.dispatchEvent(new dom.window.Event('focus'));
  expect(outsideLock.get()).toBeNull(); expect(asked).not.toContain('/door/lock'); other.close(); stop();
});
test('another device: the page begins anew and gives nothing back', async () => {
  const { openOutside } = await import('@/lib/outside-lock'); const page = await show(); page.querySelector('textarea')!.value = 'words nobody has sent'; same = false;
  await act(async () => { lockOutside('finger'); }); await act(async () => { await openOutside(() => { anew += 1; }); });
  expect(anew).toBe(1); expect(words(page)).not.toContain('March'); expect(outsideLock.get()).toBe('finger');
});
test('opened again, the chat reads what was said meanwhile, once, in place of the answer that was cut', async () => {
  const say = (id: string, role: 'user' | 'assistant', text: string, more = {}): ChatMessage => ({ id, role, text, timestamp: 1, ...more }) as ChatMessage;
  let stored = [{ role: 'user', content: 'one' }, { role: 'assistant', content: 'first answer' }], reads = 0;
  const client = { fetchJson: async () => { reads += 1; return { messages: stored }; } } as unknown as DaemonClient, config = { baseUrl: '' }, cut = { current: 'm-obs-1' as string | null }, busy = { current: false };
  let again = -1, texts: string[] = [];
  function Talk() {
    const [messages, setMessages] = useState([say('a', 'user', 'one'), say('b', 'assistant', 'first answer'), say('m-obs-1', 'assistant', 'half an', { streaming: true })]);
    again = useChatAfterLock({ sessionId: 's', client, config, cut, busy, setMessages, gone: 'gone' }); texts = messages.map((one) => one.text); return null;
  }
  root = createRoot(document.getElementById('root')!); await act(async () => { root!.render(createElement(OutsideLock, null, createElement(Talk))); });
  expect(again).toBe(0); expect(reads).toBe(0);
  await act(async () => { lockOutside('finger'); }); stored = [...stored, { role: 'user', content: 'from the phone' }, { role: 'assistant', content: 'half an hour' }];
  await press('[data-el="outside.finger"]'); expect(again).toBe(1); expect(texts).toEqual(['one', 'first answer', 'from the phone', 'half an hour']); expect(reads).toBe(1); expect(cut.current).toBeNull();
});
