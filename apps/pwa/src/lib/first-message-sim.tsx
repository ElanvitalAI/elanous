import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { toast } from 'sonner';
import { DaemonContext } from '../components/providers/DaemonProvider';
import { ChatLayout } from '../components/chat/ChatLayout';
import { ChatInput } from '../components/chat/ChatInput';
import { ChatQueueChips } from '../components/chat/ChatQueueChips';
import { ChatHistory } from '../components/chat/ChatHistory';
import { screenWords } from './screen-words';

function storage(): Storage {
  const data = new Map<string, string>();
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => { data.set(key, value); },
    removeItem: key => { data.delete(key); }, clear: () => data.clear(),
    key: index => [...data.keys()][index] ?? null, get length() { return data.size; } };
}

/** Fake the browser and daemon, not the component or its submit/queue/turn path. */
export async function firstMessageTrial() {
  const globals = ['window', 'document', 'localStorage', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const previous = globals.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  let tree: ReactTestRenderer | undefined;
  const streams: Array<{ userText: string }> = [];
  const localStorage = storage();
  const sessionStorage = storage();
  const window = Object.assign(new EventTarget(), { localStorage, sessionStorage, innerWidth: 1200,
    location: { search: '', href: 'http://localhost:31415/app/chat' },
    history: { state: null, replaceState() {} } });
  const client = {
    connectAcp: () => { throw new Error('no ACP'); },
    voiceWsUrl: () => '', voiceCost: async () => ({}),
    fetchJson: async () => ({ messages: [] }),
    fetchResponse: async (path: string) => new Response(JSON.stringify(path === '/v1/decisions?status=open' ? { decisions: [] } : { items: [] })),
    subscribeChatEvents: () => () => {}, subscribeChatFeedbackEvents: () => () => {},
    promptStream: async (body: { userText: string }) => { streams.push(body); return { sessionId: 'session-1', text: 'reply', stopReason: 'end_turn' }; },
  };
  const render = (available: boolean, sessionId: string) => createElement(DaemonContext.Provider, {
    value: { client: client as never, config: { baseUrl: 'http://localhost:31415', token: '', provider: 'anthropic' },
      sessionId, setSessionId: () => {}, setConfig: () => {}, daemonAvailable: available },
  }, createElement(ChatLayout));
  try {
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: window });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: new EventTarget() });
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: localStorage });
    await act(async () => { tree = create(render(false, '')); });
    await act(async () => { tree!.root.findByType(ChatInput).props.onSubmit('hello before connection'); });
    const waiting = tree!.root.findByType(ChatQueueChips).props.queue.map((entry: { text: string }) => entry.text);
    const before = streams.length;
    await act(async () => { tree!.update(render(true, 'session-1')); });
    const sent = streams.map(entry => entry.userText);
    const replies = tree!.root.findByType(ChatHistory).props.messages.filter((message: { role: string; text: string }) => message.role === 'assistant' && message.text === 'reply').length;
    await act(async () => { tree!.update(render(true, 'session-1')); });
    return { waiting, before, sent, replies, afterRepeat: streams.length };
  } finally {
    if (tree) await act(async () => { tree!.unmount(); });
    globals.forEach((key, index) => { const descriptor = previous[index]; if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); });
  }
}

export async function offlineCommandTrial(language: string) {
  const globals = ['window', 'document', 'localStorage', 'navigator', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const previous = globals.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  let tree: ReactTestRenderer | undefined;
  const streams: Array<{ userText: string }> = [];
  const errors: string[] = [];
  const origError = toast.error;
  toast.error = ((message: unknown) => { errors.push(String(message)); return '' as never; }) as typeof toast.error;
  const localStorage = storage();
  const sessionStorage = storage();
  const win = Object.assign(new EventTarget(), { localStorage, sessionStorage, innerWidth: 1200,
    location: { search: '', href: 'http://localhost:31415/app/chat' },
    history: { state: null, replaceState() {} } });
  const client = {
    connectAcp: () => { throw new Error('no ACP'); },
    voiceWsUrl: () => '', voiceCost: async () => ({}),
    fetchJson: async () => ({ messages: [] }),
    fetchResponse: async (path: string) => new Response(JSON.stringify(path === '/v1/decisions?status=open' ? { decisions: [] } : { items: [] })),
    subscribeChatEvents: () => () => {}, subscribeChatFeedbackEvents: () => () => {},
    promptStream: async (body: { userText: string }) => { streams.push(body); return { sessionId: 'session-1', text: 'reply', stopReason: 'end_turn' }; },
  };
  const render = (available: boolean, sessionId: string) => createElement(DaemonContext.Provider, {
    value: { client: client as never, config: { baseUrl: 'http://localhost:31415', token: '', provider: 'anthropic' },
      sessionId, setSessionId: () => {}, setConfig: () => {}, daemonAvailable: available },
  }, createElement(ChatLayout));
  try {
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: win });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: new EventTarget() });
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: localStorage });
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language } });
    await act(async () => { tree = create(render(false, '')); });
    const input = () => tree!.root.findByType(ChatInput);
    await act(async () => { input().props.onSubmit(':help'); });
    const helpShown = (tree!.root.findByType(ChatHistory).props.messages as Array<{ role: string; text: string }>)
      .some(m => m.role === 'meta' && m.text.includes('메타 명령'));
    const helpErrors = [...errors];
    errors.length = 0;
    await act(async () => { input().props.onSubmit('hello offline'); });
    const waiting = tree!.root.findByType(ChatQueueChips).props.queue.map((entry: { text: string }) => entry.text);
    await act(async () => { input().props.onSubmit(':clear'); });
    const afterClear = (tree!.root.findByType(ChatHistory).props.messages as unknown[]).length;
    await act(async () => { input().props.onSubmit(':status'); });
    const statusErrors = [...errors];
    const restoredStatus = input().findByType('textarea').props.value;
    await act(async () => { tree!.update(render(true, 'session-1')); });
    const sent = streams.map(entry => entry.userText);
    await act(async () => { tree!.update(render(true, 'session-1')); });
    return {
      helpShown, helpErrors, waiting, afterClear, statusErrors, restoredStatus, sent,
      expectedReason: screenWords('The service is not connected. Please try again when it is ready.', language.startsWith('ko')),
      afterRepeat: streams.length,
    };
  } finally {
    toast.error = origError;
    if (tree) await act(async () => { tree!.unmount(); });
    globals.forEach((key, index) => { const descriptor = previous[index]; if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); });
  }
}
