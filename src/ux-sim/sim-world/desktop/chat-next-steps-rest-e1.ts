import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { runChatTurnAcp } from '../../../../apps/pwa/src/lib/chat-runtime.js';
import { DaemonClient, type AcpConnection, type AcpFrameHandler } from '../../../../apps/pwa/src/lib/daemon-client.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = requirePwa('react');
const { renderToStaticMarkup } = requirePwa('react-dom/server');
const viewModule = '../../../../apps/pwa/src/components/chat/ChatMessage.tsx';
const { ChatMessageView } = await import(viewModule);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-NEXT-STEPS-REST-E1',
  title: 'Answers without next steps show no next-step section',
  async run(ctx) {
    const listeners = new Set<AcpFrameHandler>();
    let answer = 'The answer is 42.';
    const acp: AcpConnection = {
      on(_kind, listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
      async send(method) {
        if (method !== 'session/prompt') throw new Error(`Unexpected ACP method: ${method}`);
        for (const listener of listeners) listener({ kind: 'sessionUpdate', method: 'session/update', params: {
          sessionId: 'sim-chat', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: answer } },
        } });
        return { stopReason: 'end_turn' };
      },
      onAny: () => () => {}, onRequest: () => () => {}, onState: () => () => {},
      state: 'OPEN', close: () => {}, readyState: 1, ready: Promise.resolve('sim-chat'),
    };
    async function turn() {
      const { message } = await runChatTurnAcp(acp, 'Answer my question', {
        client: new DaemonClient({ baseUrl: '', token: '', provider: 'synthetic' }),
        sessionId: 'sim-chat', provider: 'synthetic', setSessionId: () => {},
      }, {});
      return JSDOM.fragment(renderToStaticMarkup(createElement(ChatMessageView, { message, minimal: true })));
    }
    const plain = await turn();
    answer = 'The answer is 42.\n\nNext step: Check the result.';
    const withStep = await turn();
    const checks = {
      noSection: plain.querySelector('[data-chat-answer]')?.textContent === 'The answer is 42.' && plain.querySelectorAll('section, button').length === 0 && !/next step/i.test(plain.textContent ?? ''),
      existingAnswer: withStep.querySelector('[data-chat-answer]')?.textContent?.includes('Next step: Check the result.') === true && withStep.querySelectorAll('section, button').length === 0,
    };
    ctx.recorder.event('chat.next-steps.render', checks);
    return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, reason: 'answer rendering mismatch', diff: JSON.stringify({checks, html: Array.from(plain.childNodes).map(n => (n as Element).outerHTML).join('')}) };
  },
}];
