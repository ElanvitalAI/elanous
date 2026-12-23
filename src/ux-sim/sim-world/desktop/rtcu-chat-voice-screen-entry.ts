import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = pwa('react');
const { act, create } = pwa('react-test-renderer');
import { ChatInput } from '../../../../apps/pwa/src/components/chat/ChatInput.js';
import { KoreanDictation } from '../../../../apps/pwa/src/components/chat/KoreanDictation.js';
import { DaemonContext } from '../../../../apps/pwa/src/components/providers/DaemonProvider.js';
import { createChatScreenEntry } from '../../../../apps/pwa/src/lib/chat-screen-entry.js';
import { simWorldScenarios as gateScene } from './rtcu-chat-voice-screen.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'rtcu-chat-voice-screen',
  title: 'A dictated screen task enters the chat composer and returns one card',
  async run(ctx) {
    const previous = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    let tree: ReturnType<typeof create> | undefined;
    try {
      const events: string[] = [];
      const actions: string[] = [];
      const cards: unknown[] = [];
      let consent = false;
      const gate = createChatScreenEntry({
        isDesktop: true, sessionId: 'synthetic-session',
        providers: { screen: 'local screen', voice: 'local speech' },
        consent: { granted: () => consent, grant: () => { consent = true; } },
        askStart: async prompt => { assert(prompt.disclosure); return true; },
        confirm: async () => true,
        onEvent: event => events.push(event.type), onCard: card => cards.push(card),
        onMessage: message => { throw new Error(message); },
        acp: { send: async (_method, params) => {
          actions.push(String(params.action));
          if (params.action === 'prepare') return { ok: true, approvalId: 'approval', planHash: 'plan' };
          assert.equal(params.action, 'run');
          return { ok: true, card: { result: 'A note was created', blocked: null, next: [], evidence: { stopReason: 'done' }, ref: { run: 'synthetic-run' } } };
        } },
      });
      const chat: string[] = [];
      const daemon = { client: { listSeatRequests: async () => ({ items: [], seats: [] }) } as never,
        config: { baseUrl: '', token: '', provider: '' }, sessionId: '', setSessionId() {}, setConfig() {} };
      await act(async () => {
        tree = create(createElement(DaemonContext.Provider, { value: daemon },
          createElement(ChatInput, { screenGate: gate, onSubmit: (text: string) => { chat.push(text); } })));
      });
      await act(async () => {
        tree!.root.findByType(KoreanDictation).props.onTranscript(':screen Notes: create a note');
        for (let i = 0; i < 20 && cards.length === 0; i++) await new Promise(resolve => setTimeout(resolve, 5));
      });
      assert.deepEqual(actions, ['prepare', 'run']);
      assert.deepEqual(events, ['disclosure', 'thinking', 'card']);
      assert.equal(cards.length, 1);
      assert.equal((cards[0] as { result: string }).result, 'A note was created');
      assert.deepEqual(chat, []);
      assert.equal(tree!.root.findByType('textarea').props.value, '');
      ctx.recorder.event('chat.composer.voice', { runs: 1, cards: cards.length });
      // The existing gate scene exercises typed input, consent, irreversible confirmation,
      // local STT fallback, overlay, and the two-Escape stop against the real gate.
      const result = await gateScene[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'gate-cases') });
      if (result.ok) return result;
      const reason = result.reason ?? 'Screen gate contract failed';
      return simWorldFailure(reason, result.diff ?? reason);
    } catch (error) {
      return simWorldFailure('Chat composer or screen gate contract failed', String(error));
    } finally {
      if (tree) await act(async () => { tree!.unmount(); });
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = previous;
    }
  },
}];
