// CHATS-DRAFT-FOLLOWS (this device's part) — words begun in one chat stand only in that chat, also after the app was closed.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { takeDraftAlong } from '@/lib/chat-draft';
import { ChatInput } from './ChatInput';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const store = new Map<string, string>();
const localStorage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); }, removeItem: (key: string) => { store.delete(key); } };
const saved = ['window', 'localStorage'].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
let tree: ReactTestRenderer | undefined;
beforeEach(() => {
  store.clear();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: localStorage });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(new EventTarget(), { localStorage, location: { search: '', href: 'http://hq/app/chat/' } }) });
});
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = undefined;
  for (const [key, was] of saved) if (was) Object.defineProperty(globalThis, key, was); else delete (globalThis as Record<string, unknown>)[key];
});

const box = (chat: string) => (
  <DaemonContext.Provider value={{ client: { listSeatRequests: async () => ({ items: [], seats: [] }) } as never, config: { baseUrl: '', token: '', provider: '' }, sessionId: chat, setSessionId: () => {}, setConfig: () => {} } as never}>
    <ChatInput key={chat.startsWith('same') ? 'same' : chat} onSubmit={() => {}} />
  </DaemonContext.Provider>
);
/** Another chat is opened: the page builds its box anew (ChatPanel). */
const open = async (chat: string) => { await act(async () => { if (tree) tree.update(box(chat)); else tree = create(box(chat)); }); };
const close = async () => { await act(async () => tree!.unmount()); tree = undefined; };
const words = () => tree!.root.findByType('textarea').props.value as string;
const write = async (text: string) => {
  await act(async () => { tree!.root.findByType('textarea').props.onChange({ target: { value: text } }); });
  await act(async () => { await new Promise((done) => setTimeout(done, 350)); }); // wait: the page keeps the words 300 ms after the last letter
};

test('words begun in one chat stand only there, and come back with it, also after the app was closed', async () => {
  await open('trip');
  await write('내일 아침 기차로');
  await open('dinner');
  expect(words()).toBe('');
  await write('저녁은');
  await open('trip');
  expect(words()).toBe('내일 아침 기차로');
  await close();
  await open('dinner');
  expect(words()).toBe('저녁은');
  await write('');
  await open('trip');
  await write('');
  await open('dinner');
  expect(words()).toBe('');
  expect([...store.keys()].filter((key) => key.includes('chat.'))).toEqual([]);
});

test('words of before this change stay in the chat that opens; a chat that gets its lasting id keeps its words', async () => {
  store.set('elanous.pwa.snapshot.chatInput.singleton', JSON.stringify('예전 글'));
  await open('same-new');
  expect(words()).toBe('예전 글');
  takeDraftAlong('same-new', 'same-lasting');
  await open('same-lasting');
  expect(words()).toBe('예전 글');
  await open('other');
  expect(words()).toBe('');
  await open('same-lasting');
  expect(words()).toBe('예전 글');
});

test('the next device has the words in its box with a line that says where they were begun; the line goes at the first letter', async () => {
  let kept: { text: string; at: number; device: string | null; rev: number } | null = null;
  const asked: string[] = [];
  const fetchResponse = async (path: string, init?: { method?: string; body?: string }) => {
    if (!path.endsWith('/continuity')) return new Response('', { status: 404 });
    asked.push(`${init?.method ?? 'GET'} ${path}`);
    const next = init?.body ? JSON.parse(init.body) as { text: string; rev: number } : null, mine = !!next && next.rev === (kept?.rev ?? 0);
    if (mine) kept = { text: next!.text, rev: next!.rev + 1, at: Date.now() - 120_000, device: 'iPhone' };
    return Response.json({ here: true, kept: mine, draft: kept });
  };
  const page = (
    <DaemonContext.Provider value={{ client: { listSeatRequests: async () => ({ items: [], seats: [] }), fetchResponse } as never, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'trip', setSessionId: () => {}, setConfig: () => {} } as never}>
      <ChatInput onSubmit={() => {}} />
    </DaemonContext.Provider>
  );
  const was = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: Object.assign(new EventTarget(), { visibilityState: 'visible', cookie: '' }) });
  try {
    await act(async () => { tree = create(page); });
    await write('내일 아침 기차로');
    await close(); // the page goes: the words are at the chat's computer before the pause is over
    expect(asked.at(-1)).toBe('PUT /v1/sessions/store/trip/continuity');
    expect(kept!.text).toBe('내일 아침 기차로');
    store.clear(); // another device
    await act(async () => { tree = create(page); });
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); }); // wait: the answer of the chat's computer
    expect(words()).toBe('내일 아침 기차로');
    const line = () => tree!.root.findAll((node) => node.type === 'div' && node.props['data-elanous-draft'] === 'came');
    expect(line()).toHaveLength(1);
    expect(JSON.stringify(tree!.toJSON())).toContain('2m ago');
    await act(async () => { line()[0]!.findByType('button').props.onClick(); });
    expect(words()).toBe('');
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); }); // wait: the clear reaches the chat computer
    expect(kept!.text).toBe('');
    await write('내일 아침 기차로 두 장');
    expect(line()).toHaveLength(0);
    await close();
  } finally { if (was) Object.defineProperty(globalThis, 'document', was); else delete (globalThis as Record<string, unknown>).document; }
});
