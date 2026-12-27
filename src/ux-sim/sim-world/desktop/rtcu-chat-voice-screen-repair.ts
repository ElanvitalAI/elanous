import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { ChatInput } from '../../../../apps/pwa/src/components/chat/ChatInput.js';
import { DaemonContext } from '../../../../apps/pwa/src/components/providers/DaemonProvider.js';
import { createChatScreenEntry } from '../../../../apps/pwa/src/lib/chat-screen-entry.js';
import { createScreenChatGate, type ScreenChatCard, type ScreenChatEvent } from '../../../../apps/pwa/src/lib/chat-screen-gate.js';
import { simWorldScenarios as normalScene } from './rtcu-chat-voice-screen-entry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = pwa('react');
const { act, create } = pwa('react-test-renderer');
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-CHAT-VOICE-SCREEN-REPAIR',
  title: 'Desktop composer Esc stops screen preparation and unanswered prompts',
  async run(ctx) {
    const old = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    let tree: ReturnType<typeof create> | undefined;
    try {
      for (const phase of ['prepare', 'start approval', 'consent', 'confirmation'] as const) {
        const prepare = deferred<{ ok: boolean; approvalId: string; planHash: string }>();
        const prompt = deferred<boolean>();
        const cards: ScreenChatCard[] = [];
        const actions: string[] = [];
        const events: ScreenChatEvent[] = [];
        const gate = phase === 'prepare' || phase === 'start approval'
          ? createChatScreenEntry({
            isDesktop: true, sessionId: 'test', providers: { screen: 'test', voice: 'test' },
            consent: { granted: () => false, grant: () => {} },
            acp: { send: async (_method, params) => {
              actions.push(String(params.action));
              if (params.action === 'stop') return { ok: true };
              assert.equal(params.action, 'prepare');
              return phase === 'prepare' ? prepare.promise : { ok: true, approvalId: 'a', planHash: 'h' };
            } },
            askStart: () => { actions.push('approval'); return prompt.promise; }, confirm: async () => true,
            onEvent: event => events.push(event), onCard: card => cards.push(card), onMessage: message => { throw new Error(message); },
          })
          : createScreenChatGate({
            providers: { screen: 'test', voice: 'test' },
            consent: { granted: () => phase !== 'consent', grant: () => {} },
            ask: () => { actions.push('consent'); return prompt.promise; },
            confirm: () => { actions.push('confirmation'); return prompt.promise; },
            run: async () => { actions.push('run'); throw new Error('unexpected run'); },
            emit: event => { events.push(event); if (event.type === 'card') cards.push(event.card); },
          });
        const chat: string[] = [];
        const daemon = { client: { listSeatRequests: async () => ({ items: [], seats: [] }) } as never,
          config: { baseUrl: '', token: '', provider: '' }, sessionId: '', setSessionId() {}, setConfig() {} };
        await act(async () => { tree = create(createElement(DaemonContext.Provider, { value: daemon },
          createElement(ChatInput, { screenGate: gate, onSubmit: (text: string) => chat.push(text) }))); });
        const text = phase === 'confirmation' ? ':screen Notes: delete old note' : ':screen Notes: write hello';
        await act(async () => { tree!.root.findByType('textarea').props.onChange({ target: { value: text } }); });
        const key = (name: string) => tree!.root.findByType('textarea').props.onKeyDown({ key: name, shiftKey: false, preventDefault() {} });
        await act(async () => { key('Enter'); await tick(); });
        assert.equal(actions[0], phase === 'consent' || phase === 'confirmation' ? phase : 'prepare');
        if (phase === 'start approval') assert.deepEqual(actions, ['prepare', 'approval']);
        await act(async () => { key('Escape'); key('Escape'); await tick(); });
        assert.equal(cards.length, 1, `${phase}: Esc twice must deliver one card before prompt resolves`);
        assert.equal(cards[0]?.stopped, true);
        assert.equal(gate.running(), false, `${phase}: stop must release slot`);
        assert.deepEqual(chat, []);
        prepare.resolve({ ok: true, approvalId: 'a', planHash: 'h' });
        prompt.resolve(true);
        await act(async () => { await tick(); });
        assert.equal(cards.length, 1);
        assert.equal(actions.includes('run'), false);
        if (phase === 'prepare' || phase === 'start approval') assert.equal(actions.filter(action => action === 'stop').length, 1);
        ctx.recorder.event('chat.screen.cancelled', { phase, cards: cards.length, actions });
        await act(async () => { tree!.unmount(); });
        tree = undefined;
      }
      return await normalScene[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'normal') });
    } catch (error) {
      return simWorldFailure('Desktop screen stop repair failed', String(error));
    } finally {
      if (tree) await act(async () => { tree!.unmount(); });
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = old;
    }
  },
}];
