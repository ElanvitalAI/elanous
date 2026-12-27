import { createRequire } from 'node:module';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-NEXT-STEPS-REST-U1',
  title: 'Finished answers offer up to three next steps as buttons',
  async run(ctx) {
    const layoutModule = '../../../../apps/pwa/src/components/chat/ChatLayout.tsx';
    const providerModule = '../../../../apps/pwa/src/components/providers/DaemonProvider.tsx';
    const historyModule = '../../../../apps/pwa/src/components/chat/ChatHistory.tsx';
    const debugModule = '../../../../apps/pwa/src/lib/debug.ts';
    const { ChatLayout } = await import(layoutModule);
    const { ChatHistory } = await import(historyModule);
    const { DaemonContext } = await import(providerModule);
    const { _resetDebugForwarderForTest } = await import(debugModule);
    const { createElement } = requirePwa('react');
    const { act, create } = requirePwa('react-test-renderer');
    const makeStorage = () => { const map = new Map<string, string>(); return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, removeItem: (k: string) => { map.delete(k); } }; };
    const localStorage = makeStorage();
    localStorage.setItem('elanous.pwa.debug.forward', 'off');
    const turns: string[] = [];
    // Up to three offered steps: one and three render buttons, four is left as ordinary text.
    const answers = [
      'Answer ready.\n\n## Next steps\n- Show details\n- Check status\n- Explain results',
      'Answer ready.\n\n## Next steps\n- One\n- Two\n- Three\n- Four',
      'Answer ready.\n\n## Next steps\n- Show details',
    ];
    let caseIndex = 0;
    const acp = { ready: Promise.resolve('sim-conversation'), on: () => () => {}, onAny: () => () => {}, onRequest: () => () => {}, close: () => {}, send: async () => ({ stopReason: 'end_turn' }) };
    const client = {
      fetchJson: async (path: string) => path.startsWith('/v1/sessions/store/') ? { messages: [{ role: 'user', content: 'Earlier question' }, { role: 'assistant', content: answers[caseIndex] }] } : { items: [], projects: [], organs: [] },
      fetchResponse: async () => Response.json({ items: [], decisions: [] }),
      connectAcp: () => { throw new Error('Use streaming transport'); },
      voiceWsUrl: () => '', subscribeChatEvents: () => () => {}, subscribeChatFeedbackEvents: () => () => {},
      promptStream: async (body: { userText: string }) => { turns.push(body.userText); return { sessionId: 'sim-conversation', text: 'Received', stopReason: 'end_turn' }; },
    };
    const daemon = { client, sessionId: 'sim-conversation', config: { baseUrl: 'http://device', provider: '', token: '' }, setSessionId() {}, setConfig() {} };
    const globals = { window: Object.assign(new EventTarget(), { location: { href: 'http://device/app/chat/', search: '', hash: '' }, sessionStorage: makeStorage(), localStorage, innerWidth: 1200, setTimeout, clearTimeout, navigator: { platform: 'Win32' } }), document: new EventTarget(), localStorage, IS_REACT_ACT_ENVIRONMENT: true };
    const original = Object.getOwnPropertyDescriptors(globalThis);
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    let tree: ReturnType<typeof create> | undefined;
    try {
      const mount = async () => { await act(async () => { tree = create(createElement(DaemonContext.Provider, { value: daemon }, createElement(ChatLayout))); }); };
      const buttons = () => tree!.root.findAllByProps({ 'data-elanous-next-steps': true }).flatMap((group: { findAllByType: (type: string) => Array<{ props: { children: unknown } }> }) => group.findAllByType('button'));
      const labels = (rows: Array<{ props: { children: unknown } }>) => rows.map((button) => button.props.children);
      // Three offered steps: exactly three buttons, one click sends its own words as the next turn.
      await mount();
      const history = tree!.root.findByType(ChatHistory).props.messages;
      if (history.length !== 2 || history[1].text !== answers[0]) throw new Error(`restored conversation changed: ${JSON.stringify(history)}`);
      const three = buttons();
      if (JSON.stringify(labels(three)) !== JSON.stringify(['Show details', 'Check status', 'Explain results'])) throw new Error(`three-step labels: ${JSON.stringify(labels(three))}`);
      await act(async () => { three[1]!.props.onClick(); });
      if (turns.at(-1) !== 'Check status' || turns.length !== 1) throw new Error(`click sent ${JSON.stringify(turns)}`);
      // More than three offered steps: none is offered as a button (the list stays ordinary answer text).
      caseIndex = 1;
      await act(async () => { tree!.unmount(); });
      await mount();
      if (buttons().length !== 0) throw new Error(`four-step list rendered buttons: ${JSON.stringify(labels(buttons()))}`);
      // A single offered step still renders its one button, and nothing is sent on its own.
      caseIndex = 2;
      await act(async () => { tree!.unmount(); });
      await mount();
      const one = buttons();
      if (JSON.stringify(labels(one)) !== JSON.stringify(['Show details'])) throw new Error(`one-step labels: ${JSON.stringify(labels(one))}`);
      if (turns.length !== 1) throw new Error(`spurious sends: ${JSON.stringify(turns)}`);
      ctx.recorder.event('chat.next-steps', { turns });
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
    finally {
      if (tree) await act(async () => { tree!.unmount(); });
      _resetDebugForwarderForTest();
      for (const key of Object.keys(globals)) { if (original[key]) Object.defineProperty(globalThis, key, original[key]); else Reflect.deleteProperty(globalThis, key); }
    }
  },
}];
