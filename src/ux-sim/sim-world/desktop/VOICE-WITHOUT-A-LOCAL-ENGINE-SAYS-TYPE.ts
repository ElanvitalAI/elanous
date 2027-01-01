import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { ChatInput } from '../../../../apps/pwa/src/components/chat/ChatInput.js';
import { KoreanDictation } from '../../../../apps/pwa/src/components/chat/KoreanDictation.js';
import { DaemonContext } from '../../../../apps/pwa/src/components/providers/DaemonProvider.js';
import { createChatScreenEntry } from '../../../../apps/pwa/src/lib/chat-screen-entry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = pwa('react');
const { act, create } = pwa('react-test-renderer');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VOICE-WITHOUT-A-LOCAL-ENGINE-SAYS-TYPE',
  title: 'No local speech engine: type the task in chat',
  async run(ctx) {
    const keys = ['navigator', 'SpeechRecognition', 'webkitSpeechRecognition', 'IS_REACT_ACT_ENVIRONMENT'] as const;
    const saved = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
    const fetch = globalThis.fetch;
    let tree: ReturnType<typeof create> | undefined;
    try {
      Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
      let requests = 0;
      globalThis.fetch = Object.assign(
        async (..._args: Parameters<typeof fetch>): Promise<Response> => { requests++; throw new Error('unexpected network'); },
        { preconnect: (..._args: Parameters<typeof fetch.preconnect>): void => { requests++; throw new Error('unexpected network'); } },
      );
      for (const [language, message] of [
        ['en-US', 'On-device speech recognition is unavailable. Type the task instead.'],
        ['ko-KR', '이 기기에서 음성 인식을 사용할 수 없습니다. 대신 작업을 입력해 주세요.'],
      ]) {
        Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language } });
        Reflect.deleteProperty(globalThis, 'SpeechRecognition');
        Reflect.deleteProperty(globalThis, 'webkitSpeechRecognition');
        const events: string[] = [], actions: string[] = [], cards: unknown[] = [];
        let consent = false;
        const gate = createChatScreenEntry({
          isDesktop: true, sessionId: 'synthetic-session', providers: { screen: 'screen', voice: 'voice' },
          consent: { granted: () => consent, grant: () => { consent = true; } },
          askStart: async prompt => { assert(prompt.disclosure); return true; }, confirm: async () => true,
          onEvent: event => events.push(event.type), onCard: card => cards.push(card),
          onMessage: message => { throw new Error(message); },
          acp: { send: async (_method, params) => {
            actions.push(String(params.action));
            if (params.action === 'prepare') return { ok: true, approvalId: 'approval', planHash: 'plan' };
            assert.equal(params.action, 'run');
            return { ok: true, card: { result: 'A note was created', blocked: null, next: [], evidence: { stopReason: 'done' }, ref: { run: 'synthetic-run' } } };
          } },
        });
        const daemon = { client: { listSeatRequests: async () => ({ items: [], seats: [] }) } as never,
          config: { baseUrl: '', token: '', provider: '' }, sessionId: '', setSessionId() {}, setConfig() {} };
        await act(async () => { tree = create(createElement(DaemonContext.Provider, { value: daemon },
          createElement(ChatInput, { screenGate: gate, onSubmit: () => { throw new Error('unexpected chat'); } }))); });
        const pressMic = async () => act(async () => { tree!.root.findByType(KoreanDictation).findByType('button').props.onClick(); });
        const status = () => tree!.root.findAllByProps({ role: 'status' }).map((node: { children: unknown[] }) => node.children.join(''));
        await pressMic();
        assert(status().includes(message));
        assert.deepEqual(actions, []); assert.deepEqual(events, []); assert.equal(requests, 0);
        await act(async () => { tree!.root.findByType('textarea').props.onChange({ target: { value: ':screen Notes: create a note' } }); });
        await act(async () => {
          tree!.root.findByType('textarea').props.onKeyDown({ key: 'Enter', shiftKey: false, preventDefault() {} });
          for (let i = 0; i < 50 && !cards.length; i++) await new Promise(resolve => setTimeout(resolve, 5));
        });
        assert.deepEqual(events, ['disclosure', 'thinking', 'card']);
        assert.deepEqual(actions, ['prepare', 'run']); assert.equal(cards.length, 1); assert.equal(requests, 0);
        await act(async () => { tree!.unmount(); }); tree = undefined;
        ctx.recorder.event('chat.no-local-engine', { language, runs: 1, cards: 1 });
      }
      class RefusedRecognition {
        processLocally = false;
        onerror: ((event: { error: string; message: string }) => void) | null = null;
        start() { this.onerror?.({ error: 'not-allowed', message: '' }); }
        stop() {} abort() {}
      }
      Object.defineProperty(globalThis, 'SpeechRecognition', { configurable: true, value: RefusedRecognition });
      const daemon = { client: { listSeatRequests: async () => ({ items: [], seats: [] }) } as never,
        config: { baseUrl: '', token: '', provider: '' }, sessionId: '', setSessionId() {}, setConfig() {} };
      await act(async () => { tree = create(createElement(DaemonContext.Provider, { value: daemon },
        createElement(ChatInput, { onSubmit: () => { throw new Error('unexpected chat'); } }))); });
      await act(async () => { tree!.root.findByType(KoreanDictation).findByType('button').props.onClick(); });
      const statuses = tree!.root.findAllByProps({ role: 'status' }).map((node: { children: unknown[] }) => node.children.join(''));
      assert(statuses.includes('마이크 사용이 허락되지 않았습니다.'));
      assert(!statuses.some((s: string) => s.includes('음성 인식을 사용할 수 없습니다')));
      assert.equal(requests, 0);
      ctx.recorder.event('chat.microphone-refused', { requests });
      return { ok: true };
    } catch (error) {
      return simWorldFailure('No local speech engine chat scenario failed', String(error));
    } finally {
      if (tree) await act(async () => { tree!.unmount(); });
      keys.forEach((key, i) => saved[i] ? Object.defineProperty(globalThis, key, saved[i]!) : Reflect.deleteProperty(globalThis, key));
      globalThis.fetch = fetch;
    }
  },
}];
