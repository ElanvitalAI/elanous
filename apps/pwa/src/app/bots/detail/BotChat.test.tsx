import { afterAll, expect, test } from 'bun:test';
import { act, create } from 'react-test-renderer';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { selectedChatPersona } from '@/lib/chat-persona';
import { BotChat } from './BotChat';

const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const previous = env.IS_REACT_ACT_ENVIRONMENT;
env.IS_REACT_ACT_ENVIRONMENT = true;
afterAll(() => { env.IS_REACT_ACT_ENVIRONMENT = previous; });
const router = (push: (path: string) => void) => ({ push, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} }) as never;

test('shows only matching conversations and starts a fresh chat with the bot selected', async () => {
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  const client = { fetchJson: async () => ({ sessions: [
    { id: 'a', title: 'My chat', chatPersonaId: 'bot-a', preview: 'hello' },
    { id: 'b', title: 'Other chat', chatPersonaId: 'bot-b', preview: 'private' },
  ] }) };
  let pushed = '';
  let selectedSession = '';
  let tree!: ReturnType<typeof create>;
  try {
    await act(async () => { tree = create(<AppRouterContext.Provider value={router(path => { pushed = path; })}><DaemonContext.Provider value={{ client, setSessionId: (id: string) => { selectedSession = id; } } as never}><BotChat id="bot-a" /></DaemonContext.Provider></AppRouterContext.Provider>); });
    expect(JSON.stringify(tree.toJSON())).toContain('My chat');
    expect(JSON.stringify(tree.toJSON())).not.toContain('Other chat');
    expect(tree.root.findAllByType('a').some(a => a.props.href === '/chat?session=a')).toBe(true);
    await act(async () => { tree.root.findAllByType('button').find(b => b.props.children === 'Start a conversation')!.props.onClick(); });
    const session = new URL(`https://local${pushed}`).searchParams.get('session')!;
    expect(session).toBeTruthy(); expect(session).not.toBe('a');
    expect(selectedSession).toBe(session);
    expect(selectedChatPersona(session, storage)).toBe('bot-a');
  } finally {
    if (tree) await act(async () => tree.unmount());
    if (oldStorage) Object.defineProperty(globalThis, 'localStorage', oldStorage); else delete (globalThis as { localStorage?: Storage }).localStorage;
  }
});

test('empty and error are different', async () => {
  let fail = false;
  const client = { fetchJson: async () => { if (fail) throw new Error('offline'); return { sessions: [] }; } };
  const render = () => <AppRouterContext.Provider value={router(() => {})}><DaemonContext.Provider value={{ client } as never}><BotChat id="bot-a" /></DaemonContext.Provider></AppRouterContext.Provider>;
  let tree!: ReturnType<typeof create>;
  await act(async () => { tree = create(render()); });
  expect(JSON.stringify(tree.toJSON())).toContain('No conversations yet.');
  await act(async () => tree.unmount()); fail = true;
  await act(async () => { tree = create(render()); });
  expect(JSON.stringify(tree.toJSON())).toContain('Conversations could not be read.');
  expect(JSON.stringify(tree.toJSON())).not.toContain('No conversations yet.');
  await act(async () => tree.unmount());
});
