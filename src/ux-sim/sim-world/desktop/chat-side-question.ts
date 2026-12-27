import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import type { SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-SIDE-QUESTION',
  title: 'A side question uses the chat without interrupting it',
  async run(ctx) {
    const React = pwa('react');
    const { create, act } = pwa('react-test-renderer');
    const g = globalThis as Record<string, unknown>;
    const keys = ['window', 'document', 'localStorage', 'IS_REACT_ACT_ENVIRONMENT', 'HTMLElement', 'Element', 'Node'];
    const saved = new Map(keys.map(k => [k, Object.getOwnPropertyDescriptor(g, k)]));
    const storage = () => {
      const values = new Map<string, string>();
      return { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => values.set(k, v), removeItem: (k: string) => values.delete(k), clear: () => values.clear(), key: (i: number) => [...values.keys()][i] ?? null, get length() { return values.size; } };
    };
    const localStorage = storage();
    const win = Object.assign(new EventTarget(), { sessionStorage: storage(), localStorage, innerWidth: 1200, location: { search: '', href: 'https://example.test/app/chat' }, history: { state: null, replaceState() {} } });
    Object.defineProperty(g, 'window', { configurable: true, value: win });
    const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'https://example.test/app/chat' });
    Object.defineProperty(g, 'document', { configurable: true, value: dom.window.document });
    for (const key of ['HTMLElement', 'Element', 'Node'] as const) Object.defineProperty(g, key, { configurable: true, value: dom.window[key] });
    Object.assign(win, { HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node });
    Object.defineProperty(g, 'localStorage', { configurable: true, value: localStorage });
    g.IS_REACT_ACT_ENVIRONMENT = true;
    let root: any;
    try {
      const layoutPath = '../../../../apps/pwa/src/components/chat/ChatLayout.tsx';
      const inputPath = '../../../../apps/pwa/src/components/chat/ChatInput.tsx';
      const historyPath = '../../../../apps/pwa/src/components/chat/ChatHistory.tsx';
      const providerPath = '../../../../apps/pwa/src/components/providers/DaemonProvider.tsx';
      const { ChatLayout } = await import(layoutPath);
      const { ChatInput } = await import(inputPath);
      const { ChatHistory } = await import(historyPath);
      const { DaemonContext } = await import(providerPath);
      const requests: Array<{ sessionId?: string; userText: string }> = [];
      const turns: Array<{ resolve: (v: unknown) => void; signal?: AbortSignal }> = [];
      const client = {
        connectAcp: () => { throw new Error('offline ACP'); }, voiceWsUrl: () => '', voiceCost: async () => ({}),
        fetchJson: async () => ({ messages: [] }),
        fetchResponse: async () => new Response(JSON.stringify({ items: [], decisions: [] }), { status: 200 }),
        subscribeChatEvents: () => () => {}, subscribeChatFeedbackEvents: () => () => {},
        promptStream: (body: { sessionId?: string; userText: string }, options?: { signal?: AbortSignal }) => {
          requests.push(body); return new Promise(resolve => turns.push({ resolve, signal: options?.signal }));
        },
      };
      const daemon = { client, config: { baseUrl: 'https://example.test', token: '', provider: 'test' }, sessionId: 'main-session', setSessionId: () => {}, setConfig: () => {} };
      await act(async () => { root = create(React.createElement(DaemonContext.Provider, { value: daemon }, React.createElement(ChatLayout))); });
      const submit = async (text: string) => { await act(async () => { root.root.findByType(ChatInput).props.onSubmit(text); }); };
      const button = (label: string) => root.root.findAllByType('button').find((b: any) => b.children.includes(label));
      const history = () => root.root.findByType(ChatHistory).props.messages.map((m: { role: string; text: string }) => ({ role: m.role, text: m.text }));
      await submit('The project is called Starling.');
      await act(async () => { turns[0].resolve({ sessionId: 'main-session', text: 'Starling is a bookstore.', stopReason: 'end_turn' }); });
      await submit('Tell me more.');
      const before = JSON.stringify(history());
      await act(async () => { root.root.findAllByType('button').find((b: any) => b.props['aria-label'] === 'Side question').props.onClick(); });
      const section = root.root.findByType('section');
      await act(async () => { section.findByType('textarea').props.onChange({ target: { value: 'What is it?' } }); });
      await act(async () => { button('Ask side question').props.onClick(); });
      const side = requests[2];
      const contextOk = requests.length === 3 && side.sessionId !== 'main-session' && side.userText.includes('user: The project is called Starling.') && side.userText.includes('assistant: Starling is a bookstore.') && side.userText.includes('user: Tell me more.') && side.userText.includes('Side question: What is it?');
      await act(async () => { turns[2].resolve({ sessionId: side.sessionId, text: 'Starling is a bookstore.', stopReason: 'end_turn' }); });
      const unchanged = before === JSON.stringify(history()) && JSON.stringify(section.toJSON?.() ?? root.toJSON()).includes('Starling is a bookstore.');
      const running = turns[1].signal?.aborted === false;
      await act(async () => { turns[1].resolve({ sessionId: 'main-session', text: 'Main answer completed.', stopReason: 'end_turn' }); });
      const concurrentOk = running && history().some((m: { text: string }) => m.text === 'Main answer completed.');
      await act(async () => { button('Insert into conversation').props.onClick(); });
      const insertOk = history().filter((m: { text: string }) => m.text === 'Starling is a bookstore.').length === 2 && !button('Insert into conversation');
      ctx.recorder.event('side-question-checks', { contextOk, unchanged, concurrentOk, insertOk });
      if (!contextOk || !unchanged || !concurrentOk || !insertOk) return { ok: false, reason: 'side-question-check-failed', diff: JSON.stringify({ contextOk, unchanged, concurrentOk, insertOk }) };
      return { ok: true };
    } finally {
      if (root) await act(async () => { root.unmount(); });
      for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(g, key, descriptor); else delete g[key]; }
    }
  },
}];
