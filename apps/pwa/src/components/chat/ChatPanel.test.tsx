import { loadDesktopSides } from '@/lib/desktop-sides';
import { afterEach, expect, spyOn, test } from 'bun:test';
import { useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import ChatPage from '@/app/chat/page';
import { ChatPanel } from './ChatPanel';
import { ChatLayout } from './ChatLayout';
import { ChatConversationList } from './ChatConversationList';
import { _resetSessionsServiceSingletonForTest } from '@/lib/sessions-service';
import { opensWithList } from '@/lib/chat-first-view';
import { userIntentLogger } from '@/lib/user-intent-logger';
import { buildToolTraceMessage } from '../../../../../src/session/chat';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer | undefined;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = undefined;
  _resetSessionsServiceSingletonForTest();
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else delete (globalThis as { window?: Window }).window;
  if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
  else delete (globalThis as { document?: Document }).document;
  if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
  else delete (globalThis as { localStorage?: Storage }).localStorage;
});

async function mount(show: boolean, entries: Array<{ id: string; title: string; preview: string; updatedAt: string; messageCount: number; source: string; active: boolean; createdAt: string }> = [], width = 412, bare = false, search = '', fetchResponse: () => Promise<Response> = async () => Response.json({}), storedMessages: unknown[] = []) {
  const saved = new Map<string, string>();
  const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(new EventTarget(), { innerWidth: width, matchMedia: (query: string) => Object.assign(new EventTarget(), { matches: query === '(max-width: 640px)' && width <= 640 }), location: { search }, sessionStorage: { getItem: () => null }, localStorage: storage }) });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: bare ? Object.assign(new EventTarget(), { querySelector: () => ({ getAttribute: () => '1' }) }) : new EventTarget() });
  let projectId: string | null = 'p';
  const calls: Array<{ path: string; init?: RequestInit }> = [];
  const client = { fetchJson: async (path: string, init?: RequestInit) => {
    calls.push({ path, init });
    if (path === '/v1/projects') return { projects: [{ id: 'p', name: '일', createdAt: '' }, { id: 'q', name: '개인', createdAt: '' }] };
    if (init?.method === 'PATCH') {
      projectId = (JSON.parse(init.body as string) as { projectId: string | null }).projectId;
      return { ok: true };
    }
    if (path.includes('?ifExists=1')) return { meta: { projectId }, messages: storedMessages };
    return { sessions: entries, messages: [] };
  }, fetchResponse, sessionStoreEventsUrl: () => '', voiceWsUrl: () => '', connectAcp: () => { throw Error('offline'); } };
  let selected = 'one';
  function Host() {
    const [sessionId, setSessionId] = useState('one');
    selected = sessionId;
    const daemon = { client: client as never, config: { baseUrl: '', token: '', provider: '' }, sessionId, setSessionId, setConfig: () => {} };
    return <DaemonContext.Provider value={daemon}>{show ? <ChatPage /> : <ChatPanel />}</DaemonContext.Provider>;
  }
  await act(async () => { tree = create(<Host />); });
  return { root: tree!.root, getSelected: () => selected, calls, getProject: () => projectId };
}

test('standalone chat mount emits route intent while embedded chat does not', async () => {
  const emit = spyOn(userIntentLogger, 'emit').mockResolvedValue({ ok: true });
  try {
    await mount(true);
    expect(emit).toHaveBeenCalledWith({
      surface: 'pwa',
      intent: { layer: 'navigation', kind: 'pwa.navigation.chat_opened', target: { kind: 'route', id: '/chat' } },
      surface_state: { route: '/chat' },
    });
    await act(async () => tree!.unmount());
    tree = undefined;
    emit.mockClear();
    await mount(false);
    expect(emit).not.toHaveBeenCalled();
  } finally {
    emit.mockRestore();
  }
});

test('/chat at phone width: the list is a page behind a door at the top left, over the same chat', async () => {
  const { root } = await mount(true, [], 390);
  const chat = root.findByType(ChatLayout);
  expect(chat.props.mobileSimple).toBe(true);
  const status = root.findByProps({ 'data-elanous-mobile-chat-status': '' });
  const door = status.findByProps({ 'data-elanous-list-door': true });
  expect(status.findAllByType('button')[0]).toBe(door);
  expect(door.children.at(-1)).toMatch(/^(Chat list|목록)$/);
  expect(root.findAllByProps({ 'aria-controls': 'chat-conversation-drawer' })).toHaveLength(1);
  await act(async () => door.props.onClick());
  const list = root.findByProps({ id: 'chat-conversation-drawer' });
  expect(list.props.role).toBeUndefined();
  expect(list.findAllByType(ChatConversationList)).toHaveLength(1);
  expect(root.findByType(ChatLayout)).toBe(chat);
  expect(list.findByType('h1').children.join('')).toMatch(/^(Chats|대화)$/);
  // Back to the chat it was opened from, without choosing it again.
  await act(async () => list.findByProps({ 'data-elanous-list-back': true }).props.onClick());
  expect(root.findAllByProps({ id: 'chat-conversation-drawer' })).toHaveLength(0);
  expect(root.findByType(ChatLayout)).toBe(chat);
});

test('a press on a row of the list opens that chat', async () => {
  const { root, getSelected } = await mount(true, [{ id: 'older', title: '이전 대화', preview: '본문', updatedAt: new Date().toISOString(), messageCount: 2, source: 'cli', active: false, createdAt: '' }], 390);
  await act(async () => root.findByProps({ 'data-elanous-list-door': true }).props.onClick());
  const before = root.findByType(ChatLayout);
  // By its name: a chat that is being answered stands above the others, also one another file in this process left running.
  const row = root.findByProps({ id: 'chat-conversation-drawer' }).findAllByType('button').find((one) => one.findAll((node) => node.children.includes('이전 대화')).length > 0)!;
  await act(async () => row.props.onClick());
  expect(getSelected()).toBe('older');
  expect(root.findAllByProps({ id: 'chat-conversation-drawer' })).toHaveLength(0);
  expect(root.findByType(ChatLayout)).not.toBe(before);
});

test('a stored debate uses the phone card on a 744px chat page, not on desktop', async () => {
  const trace = buildToolTraceMessage('work_together', {}, {
    ok: true, together: { answer: 'Final answer', open: 'Open question', members: [{ name: 'Mina', role: 'Chair', status: 'done', words: 'A position' }] },
  });
  const stored = [trace, { role: 'assistant', content: 'Done.' }];
  const phone = await mount(true, [], 744, false, '', async () => Response.json({}), stored);
  expect(phone.root.findAllByProps({ 'data-together-phone': true })).toHaveLength(1);
  await act(async () => tree!.unmount());
  tree = undefined;
  const desktop = await mount(true, [], 1024, false, '', async () => Response.json({}), stored);
  expect(desktop.root.findAllByProps({ 'data-together-phone': true })).toHaveLength(0);
});

test('an unfolded phone shows the list beside the chat, without a door', async () => {
  const { root } = await mount(true, [], 740);
  expect(root.findByProps({ 'data-elanous-list-beside': true }).findAllByType(ChatConversationList)).toHaveLength(1);
  expect(root.findAllByProps({ 'data-elanous-list-door': true })).toHaveLength(0);
  expect(root.findAllByType(ChatLayout)).toHaveLength(1);
});

test('the page opens with the list when it is asked for, and not for a named chat', async () => {
  const list = (root: Awaited<ReturnType<typeof mount>>['root']) => root.findAllByProps({ id: 'chat-conversation-drawer' }).length;
  let at = await mount(true, [], 390, false, '?embed=desktop&list=1');
  expect(list(at.root)).toBe(1);
  await act(async () => { window.dispatchEvent(new Event('elanous:phone-new-chat')); });
  expect(list(at.root)).toBe(0);
  await act(async () => tree!.unmount());
  at = await mount(true, [], 390, false, '?embed=desktop&session=one');
  expect(list(at.root)).toBe(0);
});

test('back after a while the last chat of any device stands there; a short look away, or no answer, changes nothing', async () => {
  let last: string | null | undefined = 'from-the-mac';
  const at = await mount(true, [], 390, false, '', async () => Response.json(last === undefined ? { sessions: [] } : { last }));
  const away = async (minutes: number) => {
    Object.assign(document, { visibilityState: 'hidden' }); await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    localStorage.setItem('elanous.chat.leftAt', String(Date.now() - minutes * 60_000));
    Object.assign(document, { visibilityState: 'visible' }); await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await new Promise((done) => setTimeout(done, 5)); });
  };
  await away(1); expect(at.getSelected()).toBe('one');
  await away(20); expect(at.getSelected()).toBe('from-the-mac');
  last = undefined; await away(20); expect(at.getSelected()).toBe('from-the-mac');
  expect(at.root.findAllByProps({ id: 'chat-conversation-drawer' })).toHaveLength(0);
  expect(localStorage.getItem('elanous.chat.leftInList')).toBe('');
  // From the list back to the list, whatever was read elsewhere meanwhile; also when the phone ended the app.
  await act(async () => at.root.findByProps({ 'data-elanous-list-door': true }).props.onClick());
  last = 'another'; await away(20);
  expect(at.root.findAllByProps({ id: 'chat-conversation-drawer' })).toHaveLength(1); expect(at.getSelected()).toBe('from-the-mac');
  expect(localStorage.getItem('elanous.chat.leftInList')).toBe('1');
  // The page draws the panel twice as it opens; the first one going away takes nothing back.
  localStorage.setItem('elanous.chat.leftInList', 'as it was'); await act(async () => tree!.unmount()); tree = undefined;
  expect(localStorage.getItem('elanous.chat.leftInList')).toBe('as it was');
});

test('when the list is what a person sees first', () => {
  const at = (inList = false) => ({ getItem: (key: string) => (key.endsWith('InList') && inList ? '1' : '1000') });
  // Who left from a chat finds a chat, who left from the list finds the list, however long ago; the phone app starts with `list=1`.
  for (const search of ['', '?embed=desktop', '?mode=chat']) { expect(opensWithList(search, at())).toBe(false); expect(opensWithList(search, at(true))).toBe(true); }
  expect(opensWithList('?embed=desktop&list=1', at(), true)).toBe(false);
  expect(opensWithList('?embed=desktop&list=1', at(true), true)).toBe(true);
  expect(opensWithList('?list=1', at())).toBe(true);
  // A notice, a share or a link wins, also over the list he left from and over a list that is asked for with it.
  for (const starts of [true, false]) expect(opensWithList('?embed=desktop&list=1&session=a', at(true), starts)).toBe(false);
  for (const starts of [true, false]) expect(opensWithList('?embed=desktop&session=a', at(true), starts)).toBe(false);
});

test('1024px standalone chat keeps the desktop layout (no phone status row) and no project control', async () => {
  const { root } = await mount(true, [], 1024);
  expect(root.findAllByProps({ 'data-elanous-mobile-chat-status': '' })).toHaveLength(0);
  expect(root.findAllByProps({ 'aria-label': 'Chat menu' })).toHaveLength(0);
  expect(root.findAllByProps({ 'aria-label': '현재 대화 프로젝트' })).toHaveLength(0);
  expect(root.findAllByType('aside')).toHaveLength(1);
  expect(root.findByType(ChatLayout).props.mobileSimple).toBeUndefined();
  expect(root.findByType(ChatLayout).props.mobileActivity).toBeUndefined();
});

test('wide standalone chat preserves its fixed left list and original header', async () => {
  const { root } = await mount(true, [], 1200);
  expect(root.findAllByType('aside')).toHaveLength(1);
  expect(root.findByType('aside').props.className).toContain('w-[260px] shrink-0 flex-col border-r border-border md:flex');
  expect(root.findAllByProps({ 'data-elanous-chat-compact-header': '' })).toHaveLength(0);
  expect(root.findAllByProps({ 'aria-label': '채팅 더보기' })).toHaveLength(0);
  expect(root.findAllByProps({ 'aria-controls': 'chat-conversation-drawer' })).toHaveLength(1);
  expect(root.findByType(ChatLayout).props.leading).toBeUndefined();
});

test('the conversation list hides, stays hidden for the Chat · Terminal page too, and comes back', async () => {
  const { root } = await mount(true, [], 1200);
  const press = async (label: string) => act(async () => { root.findAllByType('button').find((b) => /left side|왼쪽/.test(String(b.props['aria-label'])) && new RegExp(label).test(String(b.props['aria-label'])))!.props.onClick(); });
  await press('Hide|숨기기');
  expect(root.findAllByType('aside')).toHaveLength(0);
  expect(loadDesktopSides(window.localStorage, 'chat')).toEqual({ left: false, right: true });
  await press('Show|보이기');
  expect(root.findAllByType('aside')).toHaveLength(1);
});

test('workspace-style ChatPanel keeps the original chat without conversation navigation', async () => {
  const { root } = await mount(false);
  expect(root.findAllByType(ChatLayout)).toHaveLength(1);
  expect(root.findAllByType(ChatConversationList)).toHaveLength(0);
});

test('bare webchat origin hides list polling and restores the active member session', async () => {
  const { root, calls } = await mount(true, [], 1200, true);
  expect(root.findAllByType(ChatConversationList)).toHaveLength(0);
  expect(calls.filter((call) => call.path.startsWith('/v1/sessions/store'))).toEqual([
    { path: '/v1/sessions/store/one?ifExists=1', init: undefined },
  ]);
});

// DESKTOP-DEFAULT-HOME-GENERIC (0.4.15 Windows rehearsal): a new person's main window is the general home — no domain bar on top.
test('the chat page (the first main view) carries no domain launcher: no «Stock indicators»', async () => {
  await mount(true);
  expect(JSON.stringify(tree!.toJSON())).not.toContain('Stock indicators');
});

test('phone width: the head line names the conversation, and the new chat of the phone app starts another one', async () => {
  const { root, getSelected } = await mount(true, [{ id: 'one', title: '가게 홈페이지', preview: '본문', updatedAt: new Date().toISOString(), messageCount: 2, source: 'cli', active: false, createdAt: '' }], 390);
  await act(async () => {});
  expect(root.findByProps({ 'data-elanous-chat-title': true }).findByType('span' as never).findAllByType('span').at(-1)!.children.join('')).toBe('가게 홈페이지');
  expect(root.findAllByProps({ 'data-phone-chat': '' })).toHaveLength(1);
  await act(async () => { window.dispatchEvent(new Event('elanous:phone-new-chat')); });
  expect(getSelected()).not.toBe('one');
});

test('a wide chat has no phone look, and the new chat button of the app works there too', async () => {
  const { root, getSelected } = await mount(true, [], 1024);
  await act(async () => { window.dispatchEvent(new Event('elanous:phone-new-chat')); });
  expect(getSelected()).not.toBe('one');
  expect(root.findAllByProps({ 'data-phone-chat': '' })).toHaveLength(0);
  expect(root.findAllByProps({ 'data-elanous-chat-title': true })).toHaveLength(0);
});
