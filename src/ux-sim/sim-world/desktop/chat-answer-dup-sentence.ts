import { runChatTurnAcp } from '../../../../apps/pwa/src/lib/chat-runtime.js';
import { DaemonClient, type AcpConnection, type AcpFrameHandler } from '../../../../apps/pwa/src/lib/daemon-client.js';
import type { SimWorldScenario } from '../types.js';

const SESSION_ID = 'chat-answer-replay';
const FIRST_CHUNK = 'Apple 사이트를 열어보세요. ';
const SECOND_CHUNK = '접속 여부는 미확인입니다.';
const FINAL_ANSWER = 'Apple 사이트를 열어보세요. 접속 여부는 미확인입니다.';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-ANSWER-DUP-SENTENCE',
  title: 'Desktop chat shows a streamed paragraph once when final synthesis repeats it',
  async run(ctx) {
    const listeners = new Set<AcpFrameHandler>();
    const acp: AcpConnection = {
      on(kind, listener) {
        if (kind === 'sessionUpdate') listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
      async send(method) {
        if (method !== 'session/prompt') throw new Error(`Unexpected ACP method: ${method}`);
        const updates = [
          { content: { type: 'text', text: FIRST_CHUNK } },
          { content: { type: 'text', text: SECOND_CHUNK } },
          {
            content: { type: 'text', text: FINAL_ANSWER },
            _meta: { elanous: { textOperation: 'replace' } },
          },
        ];
        for (const update of updates) {
          for (const listener of listeners) {
            listener({
              kind: 'sessionUpdate',
              method: 'session/update',
              params: { sessionId: SESSION_ID, update: { sessionUpdate: 'agent_message_chunk', ...update } },
            });
          }
        }
        return { stopReason: 'end_turn' };
      },
      onAny: () => () => {},
      onRequest: () => () => {},
      onState: () => () => {},
      state: 'OPEN',
      close: () => {},
      readyState: 1,
      ready: Promise.resolve(SESSION_ID),
    };

    const partials: string[] = [];
    const { message } = await runChatTurnAcp(acp, 'Open the Apple site', {
      client: new DaemonClient({ baseUrl: '', token: '', provider: 'synthetic' }),
      sessionId: SESSION_ID,
      provider: 'synthetic',
      setSessionId: () => {},
    }, {
      onPartialBlocks: (blocks) => {
        partials.push(blocks.flatMap((block) => block.kind === 'text' ? [block.text] : []).join(''));
      },
    });
    const evidence = { partials, composed: message.text, expected: FINAL_ANSWER };
    ctx.recorder.event('desktop.chat.answer-composition', evidence);
    if (partials.length !== 3 || partials[0] !== FIRST_CHUNK
      || partials[1] !== FINAL_ANSWER || partials[2] !== FINAL_ANSWER
      || message.text !== FINAL_ANSWER) {
      return { ok: false, diff: JSON.stringify(evidence) };
    }
    return { ok: true };
  },
}];
