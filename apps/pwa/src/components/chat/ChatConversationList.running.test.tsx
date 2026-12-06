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
  for (const r of runningChats()) markChatDone(r.sessionId);
  _resetSessionsServiceSingletonForTest();
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else delete (globalThis as { window?: Window }).window;
  if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
  else delete (globalThis as { localStorage?: Storage }).localStorage;
});

const now = Date.now();
const cards = [
  { id: 'a', title: 'Teachers SNS space', preview: '', updatedAt: new Date(now - 60_000).toISOString(), messageCount: 2, source: 'cli', active: false, createdAt: '' },
  { id: 'b', title: 'Shop pricing', preview: '', updatedAt: new Date(now - 120_000).toISOString(), messageCount: 3, source: 'cli', active: true, createdAt: '' },
];

async function mount() {
  const saved = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { setItem: (k: string, v: string) => saved.set(k, v), getItem: (k: string) => saved.get(k) ?? null } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(new EventTarget(), { localStorage, location: { search: '' } }) });
  const client = { fetchJson: async () => ({ sessions: cards }), sessionStoreEventsUrl: () => '' };
  const selected: string[] = [];
  const daemon = { client: client as never, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'b', setSessionId: (id: string) => selected.push(id), setConfig: () => {} };
  await act(async () => { tree = create(<DaemonContext.Provider value={daemon}><ChatConversationList /></DaemonContext.Provider>); });
  await act(async () => { await getSessionsService(client as never).forceRefresh(); });
  return { selected };
}

const runningRows = () => tree!.root.findAll((n) => typeof n.type === 'string' && n.props['data-elanous-running-chat'] !== undefined);

test('no turn in flight → no «Running» section', async () => {
  await mount();
  expect(tree!.root.findAll((n) => n.props['data-elanous-running-chats'] !== undefined).length).toBe(0);
});

test('a running turn shows its conversation on top with a dot, selecting it opens it, and it leaves when the turn ends', async () => {
  const { selected } = await mount();
  await act(async () => { markChatRunning('a'); });
  const rows = runningRows();
  expect(rows.map((r) => r.props['data-elanous-running-chat'])).toEqual(['a']);
  expect(rows[0]!.findAll((n) => n.props['data-elanous-status'] === 'running').length).toBe(1);
  expect(rows[0]!.findAll((n) => typeof n.type === 'string' && n.children.includes('Teachers SNS space')).length).toBe(1);
  await act(async () => rows[0]!.props.onClick());
  expect(selected).toEqual(['a']);
  // Two overlapping turns of the same conversation are one row, kept until the last of them ends.
  await act(async () => { markChatRunning('a'); });
  expect(runningRows().length).toBe(1);
  await act(async () => { markChatDone('a'); });
  expect(runningRows().length).toBe(1);
  await act(async () => { markChatDone('a'); });
  expect(runningRows().length).toBe(0);
});
