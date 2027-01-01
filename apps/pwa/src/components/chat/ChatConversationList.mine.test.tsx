// CHAT-LIST-ONLY-MINE — on a phone, in a browser and in the desktop window the same list: the person's chats, and one folded line for the rest.
import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { _resetSessionsServiceSingletonForTest, getSessionsService } from '@/lib/sessions-service';
import { markChatDone, markChatRunning, runningChats } from '@/lib/running-chats';
import { ChatConversationList } from './ChatConversationList';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const saved = ['window', 'localStorage', 'navigator'].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
let tree: ReactTestRenderer | undefined;
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  for (const chat of runningChats()) markChatDone(chat.sessionId);
  tree = undefined; _resetSessionsServiceSingletonForTest();
  for (const [key, was] of saved) if (was) Object.defineProperty(globalThis, key, was); else delete (globalThis as Record<string, unknown>)[key];
});

const at = new Date(2026, 11, 29, 19, 18).toISOString();
const card = (id: string, title: string, more: object = {}) => ({ id, title, preview: '', source: 'pwa', createdAt: at, updatedAt: at, messageCount: 2, active: false, ...more });
const mine = [card('t', 'Telegram chat'), card('p', 'IMG_0002.JPG', { shared: { kind: 'picture', title: 'IMG_0002.JPG' } }), card('a', '오늘 날씨', { automation: true }), card('o', '저녁 메뉴'), card('w', '[archive] 이번 주 모음', { automation: true })];

async function mount(agent: string, own: readonly object[] = mine, mode?: 'chat') {
  const went: string[] = [];
  const store = new Map([['elanous.language', 'ko']]);
  const define = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { configurable: true, value });
  define('localStorage', { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value), removeItem: (key: string) => store.delete(key) });
  define('navigator', { userAgent: agent, platform: 'iPhone', language: 'ko-KR', languages: ['ko-KR'] });
  define('window', Object.assign(new EventTarget(), { localStorage: globalThis.localStorage, navigator: globalThis.navigator, location: { search: '', href: 'http://localhost/app/chat/', origin: 'http://localhost', assign: (url: string | URL) => went.push(String(url)) } }));
  const asked: string[] = [];
  const client = { fetchJson: async (path: string) => { asked.push(path); return path === '/v1/projects' ? { projects: [] } : path === '/v1/sessions/store?system=only' || path === '/v1/sessions/store?id=r' ? { sessions: [card('r', '[retro] DIRECTOR — made up', { system: true, projectId: 'garden' })] } : path.startsWith('/v1/sessions/store?') ? { sessions: [] } : path === '/v1/sessions/store' ? { sessions: own, system: 7 } : { ok: true, rows: [], terminals: [] }; },
    fetchResponse: async () => new Response(new ReadableStream()), sessionStoreEventsUrl: () => '' };
  const picked: string[] = [];
  const daemon = { client: client as never, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'o', setSessionId: (id: string) => picked.push(id), setConfig: () => {} };
  await act(async () => { tree = create(<DaemonContext.Provider value={daemon}><ChatConversationList desktopMode={mode} /></DaemonContext.Provider>); });
  await act(async () => { await getSessionsService(client as never).forceRefresh(); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  return { asked, picked, went, text: () => JSON.stringify(tree!.toJSON()) };
}

for (const [where, agent] of [['a phone', 'Mozilla/5.0 (iPhone) Safari/604.1'], ['the desktop window', 'Mozilla/5.0 Elanous Electron/39.2.0']] as const) {
  test(`${where}: only the person's chats, and the computer's own work behind one folded line`, async () => {
    const { asked, picked, went, text } = await mount(agent);
    for (const name of ['오늘 날씨', '저녁 메뉴', '19:18', '[archive] 이번 주 모음']) expect(text()).toContain(name);
    for (const mark of ['[retro]', 'IMG_0002', 'tg:']) expect(text()).not.toContain(mark);
    expect(asked.some((path) => path.includes('system='))).toBe(false); // nothing of it is read before it is opened
    const records = () => tree!.root.findByProps({ 'data-elanous-system-records': 7 });
    const line = () => records().findAllByType('button')[0]!;
    expect(line().props['aria-expanded']).toBe(false);
    await act(async () => line().props.onClick());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(line().props['aria-expanded']).toBe(true);
    expect(text()).toContain('[retro] DIRECTOR');
    // It opens in the project it was made in.
    const record = records().findAllByType('button').find((button) => JSON.stringify(button.children.map((child) => typeof child === 'string' ? child : child.findAll((n) => typeof n.type === 'string').flatMap((n) => n.children.filter((c) => typeof c === 'string')))).includes('[retro] DIRECTOR'))!;
    await act(async () => record.props.onClick());
    if (where === 'a phone') expect(picked).toEqual(['r']); else expect(went.map((url) => new URL(url).searchParams.get('project'))).toEqual(['garden']);
    await act(async () => line().props.onClick());
    expect(text()).not.toContain('[retro]');
  });

  test(`${where}: after the server answers, local-only turns do not override its list`, async () => {
    const { asked } = await mount(agent);
    await act(async () => { for (const id of ['r', 'o', 'new']) markChatRunning(id); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(asked.filter((path) => path.includes('?id='))).toEqual([]);
    expect(tree!.root.findAll((n) => typeof n.type === 'string' && n.props['data-elanous-running-chats'] !== undefined)).toHaveLength(0);
  });

  test(`${where}: chats of one name stand in one line until it is pressed`, async () => {
    const old = new Date(Date.now() - 3 * 86_400_000).toISOString();
    const { picked, went, text } = await mount(agent, [...mine, ...['1', '2', '3'].map((n) => card(`same-${n}`, '봄 가게 시안', { updatedAt: old }))], 'chat');
    const lines = () => text().split('봄 가게 시안').length - 1, line = () => tree!.root.findByProps({ 'data-elanous-same-chats': 3 });
    expect(text()).toContain('비슷한 대화 3개');
    const folded = lines();
    await act(async () => line().findAllByType('button')[0]!.props.onClick());
    expect(lines()).toBeGreaterThanOrEqual(folded + 3);
    await act(async () => line().findAllByType('button')[1]!.props.onClick());
    if (where === 'a phone') expect(picked).toEqual(['same-1']); else expect(picked.length + went.length).toBe(1);
  });
}
