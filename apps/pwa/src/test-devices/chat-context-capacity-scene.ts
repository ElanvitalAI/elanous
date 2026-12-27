import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { DaemonContext } from '../components/providers/DaemonProvider';
import { ChatLayout } from '../components/chat/ChatLayout';

/** Exercise the real chat panel through its ACP update listener, with a synthetic outside device. */
export async function observeChatCapacity(brainTurn?: (receive: (update: unknown) => void) => Promise<void>): Promise<string[]> {
  const g = globalThis as Record<string, any>;
  const keys = ['window', 'document', 'localStorage', 'IS_REACT_ACT_ENVIRONMENT'];
  const previous = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(g, key)]));
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
  const listeners = new Set<(frame: unknown) => void>();
  const acp = {
    on: (name: string, handler: (frame: unknown) => void) => { if (name === 'sessionUpdate') listeners.add(handler); return () => listeners.delete(handler); },
    onAny: () => () => {}, onRequest: () => () => {}, close: () => {}, send: async () => ({}),
    ready: Promise.resolve('scene-session'),
  };
  const client = {
    connectAcp: () => acp, voiceWsUrl: () => '', voiceCost: async () => ({}),
    subscribeChatEvents: () => () => {}, subscribeChatFeedbackEvents: () => () => {},
    fetchJson: async () => ({ messages: [] }), fetchResponse: async () => Response.json({ items: [], decisions: [], seats: [], messages: [] }),
  };
  let view: ReturnType<typeof create> | undefined;
  try {
    g.IS_REACT_ACT_ENVIRONMENT = true;
    g.window = Object.assign(new EventTarget(), { sessionStorage: storage, localStorage: storage, innerWidth: 1200, location: { search: '', href: 'http://localhost/app/chat' }, history: { state: null, replaceState() {} } });
    g.document = new EventTarget();
    g.localStorage = storage;
    await act(async () => { view = create(createElement(DaemonContext.Provider, { value: { client, config: { baseUrl: '/', token: '', provider: '' }, sessionId: 'scene-session', setSessionId() {}, setConfig() {} } as never }, createElement(ChatLayout))); });
    const room = () => view!.root.findAll((node: any) => node.type === 'span' && node.props['data-chat-context-room'] !== undefined)[0];
    /** What shows at once, a line, then what a press shows. */
    const read = async () => {
      const at = JSON.stringify(view!.toJSON()), word = room()?.findByType('button');
      if (!word) return `${at}\n`;
      await act(async () => { word.props.onClick(); });
      const pressed = JSON.stringify(room()!.children.length > 1 ? view!.toJSON() : null);
      await act(async () => { word.props.onClick(); });
      return `${at}\n${pressed}`;
    };
    const output = [await read()];
    const send = async (update: unknown) => { await act(async () => { for (const handler of listeners) handler({ params: { sessionId: 'scene-session', update } }); }); output.push(await read()); };
    await send({ sessionUpdate: 'usage_update', used: 4200, size: 10000 });
    await send({ sessionUpdate: 'usage_update', used: 10000, size: 10000 });
    await send({ sessionUpdate: 'usage_update', used: 9 });
    if (brainTurn) {
      await act(async () => { await brainTurn(update => { for (const handler of listeners) handler({ params: { sessionId: 'scene-session', update } }); }); });
      output.push(await read());
    }
    return output;
  } finally {
    if (view) await act(async () => { view!.unmount(); });
    for (const key of keys) { const descriptor = previous.get(key); if (descriptor) Object.defineProperty(g, key, descriptor); else delete g[key]; }
  }
}
