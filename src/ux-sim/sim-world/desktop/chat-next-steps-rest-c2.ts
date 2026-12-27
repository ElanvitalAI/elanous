import { createRequire } from 'node:module';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-NEXT-STEPS-REST-C2',
  title: 'Next-step buttons send their displayed words',
  async run(ctx) {
    const chatModule = '../../../../apps/pwa/src/components/chat/ChatLayout.tsx';
    const providerModule = '../../../../apps/pwa/src/components/providers/DaemonProvider.tsx';
    const historyModule = '../../../../apps/pwa/src/components/chat/ChatHistory.tsx';
    const debugModule = '../../../../apps/pwa/src/lib/debug.ts';
    const { ChatLayout } = await import(chatModule);
    const { ChatHistory } = await import(historyModule);
    const { DaemonContext } = await import(providerModule);
    const { _resetDebugForwarderForTest } = await import(debugModule);
    const { createElement } = requirePwa('react');
    const { act, create } = requirePwa('react-test-renderer');
    const makeStorage = () => { const map = new Map<string, string>(); return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, removeItem: (k: string) => { map.delete(k); } }; };
    const localStorage = makeStorage();
    localStorage.setItem('elanous.pwa.debug.forward', 'off');
    const turns: string[] = [];
    let useAcp = false;
    const acp = { ready: Promise.resolve('sim-conversation'), on: () => () => {}, onAny: () => () => {}, onRequest: () => () => {}, close: () => {}, send: async (method: string, body: { prompt?: Array<{ text?: string }> }) => { if (method === 'session/prompt') turns.push(body.prompt?.[0]?.text ?? ''); return { stopReason: 'end_turn' }; } };
    const client = {
      fetchJson: async (path: string) => path.startsWith('/v1/sessions/store/') ? { messages: [{ role: 'user', content: 'Earlier question' }, { role: 'assistant', content: 'Ready.\n\n## Next steps\n- Review the blue draft.\n- :help\n- undo' }] } : { items: [], projects: [], organs: [] },
      fetchResponse: async () => Response.json({ items: [], decisions: [] }),
      connectAcp: () => { if (!useAcp) throw new Error('Use streaming transport'); return acp; },
      voiceWsUrl: () => '', subscribeChatEvents: () => () => {}, subscribeChatFeedbackEvents: () => () => {},
      promptStream: async (body: { userText: string }) => { turns.push(body.userText); return { sessionId: 'sim-conversation', text: 'Received', stopReason: 'end_turn' }; },
    };
    const daemon = { client, sessionId: 'sim-conversation', config: { baseUrl: 'http://device', provider: '', token: '' }, setSessionId() {}, setConfig() {} };
    const globals = { window: Object.assign(new EventTarget(), { location: { href: 'http://device/app/chat/', search: '', hash: '' }, sessionStorage: makeStorage(), localStorage, innerWidth: 1200, setTimeout, clearTimeout, navigator: { platform: 'Win32' } }), document: new EventTarget(), localStorage, IS_REACT_ACT_ENVIRONMENT: true };
    const original = Object.getOwnPropertyDescriptors(globalThis);
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    let tree: ReturnType<typeof create> | undefined;
    try {
      await act(async () => { tree = create(createElement(DaemonContext.Provider, { value: daemon }, createElement(ChatLayout))); });
      for (const transport of ['stream', 'acp']) {
        useAcp = transport === 'acp';
        for (let selected = 0; selected < 3; selected++) {
          if (tree) await act(async () => tree!.unmount());
          await act(async () => { tree = create(createElement(DaemonContext.Provider, { value: daemon }, createElement(ChatLayout))); });
          const history = tree!.root.findByType(ChatHistory).props.messages;
          if (history.length !== 2 || history[0].text !== 'Earlier question' || history[1].text !== 'Ready.\n\n## Next steps\n- Review the blue draft.\n- :help\n- undo') throw new Error('restored conversation changed');
          const options = tree!.root.findByProps({ 'data-elanous-next-steps': true }).findAllByType('button');
          const labels = options.map((button: { props: { children: string } }) => button.props.children);
          if (JSON.stringify(labels) !== JSON.stringify(['Review the blue draft.', ':help', 'undo'])) throw new Error(`visible options: ${JSON.stringify(labels)}`);
          await act(async () => { options[selected]!.props.onClick(); });
          const expected = ['Review the blue draft.', ':help', 'undo'][selected];
          if (turns.at(-1) !== expected || turns.length !== (transport === 'stream' ? 0 : 3) + selected + 1) throw new Error(`${transport} selected ${selected}, sent ${JSON.stringify(turns)}`);
        }
      }
      ctx.recorder.event('desktop.next-steps.check', { turns });
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
    finally {
      if (tree) await act(async () => tree!.unmount());
      _resetDebugForwarderForTest();
      for (const key of Object.keys(globals)) { if (original[key]) Object.defineProperty(globalThis, key, original[key]); else Reflect.deleteProperty(globalThis, key); }
    }
  },
}];
