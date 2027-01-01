import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { _resetSessionsServiceSingletonForTest, getSessionsService } from '@/lib/sessions-service';
import { markChatDone, markChatRunning, runningChats } from '@/lib/running-chats';
import { ChatConversationList } from './ChatConversationList';

// DESKTOP-SIMPLE-MODE · Running — the conversations with a turn in flight sit on top with a dot and leave when it ends.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer | undefined;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = undefined;
  for (const card of cards) delete card.turn;
  for (const r of runningChats()) markChatDone(r.sessionId);
  _resetSessionsServiceSingletonForTest();
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else delete (globalThis as { window?: Window }).window;
  if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
  else delete (globalThis as { localStorage?: Storage }).localStorage;
});

const now = Date.now();
const cards: Array<{ id: string; title: string; preview: string; updatedAt: string; messageCount: number; source: string; active: boolean; createdAt: string; turn?: 'running' | 'waiting-for-you' | null }> = [
  { id: 'a', title: 'Teachers SNS space', preview: '', updatedAt: new Date(now - 60_000).toISOString(), messageCount: 2, source: 'cli', active: false, createdAt: '' },
  { id: 'b', title: 'Shop pricing', preview: '', updatedAt: new Date(now - 120_000).toISOString(), messageCount: 3, source: 'cli', active: true, createdAt: '' },
];

async function mount(byBot?: string) {
  const saved = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { setItem: (k: string, v: string) => saved.set(k, v), getItem: (k: string) => saved.get(k) ?? null } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(new EventTarget(), { localStorage, location: { search: '' } }) });
  let snapshot = cards;
  const client = { fetchJson: async (path: string) => path === '/v1/personas' ? { personas: [{ personaId: 'mira', displayName: 'Mira · writer' }] }
    : { sessions: snapshot.map((card) => ({ ...card, ...(card.id === byBot ? { answeredBy: 'mira' } : {}) })) }, sessionStoreEventsUrl: () => '' };
  const selected: string[] = [];
  const daemon = { client: client as never, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'b', setSessionId: (id: string) => selected.push(id), setConfig: () => {} };
  await act(async () => { tree = create(<DaemonContext.Provider value={daemon}><ChatConversationList /></DaemonContext.Provider>); });
  await act(async () => { await getSessionsService(client as never).forceRefresh(); });
  return { selected, setSnapshot: (next: typeof cards) => { snapshot = next; }, refresh: async () => { await act(async () => { await getSessionsService(client as never).forceRefresh(); }); } };
}

const runningRows = () => tree!.root.findAll((n) => typeof n.type === 'string' && n.props['data-elanous-running-chat'] !== undefined);

test('no turn in flight → no «Running» section', async () => {
  await mount();
  expect(tree!.root.findAll((n) => n.props['data-elanous-running-chats'] !== undefined).length).toBe(0);
});

test('a conversation whose last answer was a bot\'s says which bot, by its name', async () => {
  await mount('b');
  const when = tree!.root.findAll((n) => n.type === 'span' && typeof n.props.className === 'string' && n.props.className.includes('text-xs')).map((n) => n.children.join(''));
  expect(when.filter((line) => line.startsWith('Mira · ')).length).toBe(1);
  expect(when.length).toBe(2);
});

test('a running turn shows its conversation on top with a dot, selecting it opens it, and it leaves when the turn ends', async () => {
  const { selected, refresh } = await mount();
  cards[0]!.turn = 'running';
  await refresh();
  const rows = runningRows();
  expect(rows.map((r) => r.props['data-elanous-running-chat'])).toEqual(['a']);
  expect(rows[0]!.findAll((n) => n.props['data-elanous-status'] === 'running').length).toBe(1);
  expect(rows[0]!.findAll((n) => typeof n.type === 'string' && n.children.includes('Teachers SNS space')).length).toBe(1);
  // Once in the whole list, saying «working», and with the same menu as any other row.
  const names = tree!.root.findAll((n) => n.type === 'button' && n.props['data-elanous-conversation-menu-toggle'] === undefined)
    .map((n) => JSON.stringify(n.findAll((x) => typeof x.type === 'string').map((x) => x.children.filter((c) => typeof c === 'string'))));
  expect(names.filter((line) => line.includes('Teachers SNS space')).length).toBe(1);
  expect(names.findIndex((line) => line.includes('Teachers SNS space'))).toBeLessThan(names.findIndex((line) => line.includes('Shop pricing')));
  expect(names.find((line) => line.includes('Teachers SNS space'))).toContain('working');
  expect(tree!.root.findAll((n) => n.type === 'button' && n.props['data-elanous-conversation-menu-toggle'] !== undefined).length).toBe(2);
  await act(async () => rows[0]!.props.onClick());
  expect(selected).toEqual(['a']);
  // A stale local turn cannot keep a row after the server says it ended.
  await act(async () => { markChatRunning('a'); });
  cards[0]!.turn = null;
  await refresh();
  expect(runningRows().length).toBe(0);
  await act(async () => { markChatDone('a'); });
});

test('server snapshots render running, waiting, and an empty list after reboot', async () => {
  const { refresh, setSnapshot } = await mount();
  cards[0]!.turn = 'running';
  await refresh();
  expect(runningRows().map((row) => row.props['data-elanous-running-chat'])).toEqual(['a']);
  expect(runningRows()[0]!.findAll((node) => node.props['data-elanous-status'] === 'running').length).toBe(1);
  cards[0]!.turn = 'waiting-for-you';
  await refresh();
  expect(runningRows().map((row) => row.props['data-elanous-running-chat'])).toEqual(['a']);
  expect(runningRows()[0]!.findAll((node) => typeof node.type === 'string' && node.children.includes('waiting')).length).toBe(1);
  await act(async () => { markChatRunning('a'); });
  setSnapshot([]);
  await refresh();
  expect(runningRows().length).toBe(0);
});

test('a search leaves out a running chat that does not match', async () => {
  const { refresh } = await mount();
  cards[0]!.turn = 'running';
  await refresh();
  await act(async () => tree!.root.findByType('input').props.onChange({ target: { value: 'Shop' } }));
  expect(runningRows().length).toBe(0);
  await act(async () => tree!.root.findByType('input').props.onChange({ target: { value: 'Teachers' } }));
  expect(runningRows().length).toBe(1);
});
