import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { ChatMessageView } from '../../../../apps/pwa/src/components/chat/ChatMessage.js';

const pwaRequire = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = pwaRequire('react') as { createElement: (component: typeof ChatMessageView, props: Parameters<typeof ChatMessageView>[0]) => unknown };
const { renderToStaticMarkup } = pwaRequire('react-dom/server') as { renderToStaticMarkup: (element: unknown) => string };
import { spyOn } from 'bun:test';
import * as core from '../../../core-turn/run-core-turn.js';
import * as config from '../../../user-config.js';
import { bridgeCoreTurnToAcp, extractLastAssistantText } from '../../../acp/core-turn-bridge.js';
import type { AcpTurnContext } from '../../../acp/server.js';
import { DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import { SessionStore } from '../../../session/session-store.js';
import { wireDaemonHistoryToStore, makeSessionStoreReadThrough } from '../../../nexus/api/session-history-mirror.js';
import { handleSessionsStoreGet } from '../../../nexus/api/sessions-store.js';
import { restorableChatMessages } from '../../../../apps/pwa/src/lib/session-restore.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SAVED-ANSWER-AND-ITS-CHECK-TEXT-AGREE',
  title: 'Saved answer and its complete check text agree after restart',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'sessions');
    const oldRoot = process.env.ELANOUS_SESSION_ROOT;
    process.env.ELANOUS_SESSION_ROOT = root;
    const oldMode = process.env.ELANOUS_LLM_MODE;
    process.env.ELANOUS_LLM_MODE = 'real';
    const base = config.getUserConfig();
    const cfg = spyOn(config, 'getUserConfig').mockReturnValue({ ...base,
      llm: { ...base.llm, provider: 'openai', model: 'sim', fallbackChain: [] },
      chat: { ...base.chat, autoCompact: { ...base.chat.autoCompact, enabled: false } },
    });
    const checks = `Check: bun test\n${'full check output line\n'.repeat(400)}END-OF-CHECK`;
    const answer = 'The answer is complete.';
    let withCheck = true;
    const coreSpy = spyOn(core, 'runCoreTurn').mockImplementation(async (turn) => {
      const finalText = withCheck ? `${answer}\n\n${checks}` : answer;
      turn.callbacks?.onText?.(answer, answer);
      if (withCheck) turn.callbacks?.onFinalAnswerSupplement?.({ answer, supplement: checks, finalText });
      await turn.callbacks?.onTurnComplete?.([{ role: 'assistant', content: finalText }]);
      return { stopReason: 'end_turn', finalText };
    });
    let cleanupHistory: (() => void) | undefined;
    try {
      const store = new SessionStore(root);
      const history = new DaemonSessionHistory();
      const unwire = wireDaemonHistoryToStore(history, store);
      cleanupHistory = unwire;
      const screen: string[] = [];
      const run = bridgeCoreTurnToAcp({
        getMessages: () => [{ role: 'user', content: 'answer' }], getTools: () => [],
        dispatchTool: async () => ({ output: '' }),
        onTurnComplete: ({ sessionId, newMessages }) => history.append(sessionId, newMessages),
      });
      const turn = (sessionId: string) => run({ sessionId, cwd: ctx.universeRoot, userText: 'answer',
        promptBlocks: [{ type: 'text', text: 'answer' }], isAborted: () => false,
        push: async (text: string) => { screen.push(text); },
        pushWithMeta: async (text: string) => { screen.push(text); },
        pushSessionUpdate: async () => {}, pushToolCall: async () => {}, pushToolResult: async () => {},
        pushUsage: async () => {}, requestApproval: async () => 'allow-once',
      } as unknown as AcpTurnContext);
      await turn('elanous-session-checks');
      assert.equal(screen.join(''), answer);
      assert.equal(extractLastAssistantText(history.get('elanous-session-checks')), answer);
      withCheck = false;
      await turn('elanous-session-no-checks');
      assert.equal(history.get('elanous-session-no-checks').at(-1)?.finalAnswerCheckText, undefined);
      assert.equal(store.load('elanous-session-no-checks')?.messages.at(-1)?.content, 'The answer is complete.');
      unwire();
      // Recreate both the store and daemon history, then use the real history HTTP reader and PWA hydration.
      const restartedStore = new SessionStore(root);
      const restarted = new DaemonSessionHistory({ readThrough: makeSessionStoreReadThrough(restartedStore) });
      assert.equal(restarted.get('elanous-session-checks').at(-1)?.finalAnswerCheckText, checks);
      assert.equal(restarted.get('elanous-session-no-checks').at(-1)?.content, 'The answer is complete.');
      const response = handleSessionsStoreGet(new Request('http://localhost/v1/sessions/store/elanous-session-checks'), 'elanous-session-checks', { noAuth: true } as never);
      assert.equal(response.status, 200);
      const data = await response.json() as { messages: Array<{ role: string; content: string; finalAnswerCheckText?: string }> };
      const restored = restorableChatMessages(data.messages, 0);
      assert.equal(restored.at(-1)?.text, answer);
      assert.equal(restored.at(-1)?.finalAnswerCheckText, checks);
      for (const minimal of [true, false]) {
        const html = renderToStaticMarkup(createElement(ChatMessageView, { message: restored.at(-1)!, minimal }));
        assert.match(html, /<details[^>]*data-final-answer-checks/);
        assert.match(html, /<summary>[^<]+<\/summary>/);
        assert.ok(html.includes(checks), 'rendered check text remains complete and openable');
        assert.ok(html.includes('<details data-final-answer-checks="true"><summary>'));
        assert.ok(html.includes(`<pre class="whitespace-pre-wrap break-words">${checks}</pre></details>`));
      }
      assert.equal(restartedStore.load('elanous-session-no-checks')?.messages.at(-1)?.content, 'The answer is complete.');
      assert.ok(checks.length > 240);
      ctx.recorder.event('check-text-reopened', { length: checks.length, answer });
      return { ok: true };
    } finally {
      cleanupHistory?.();
      coreSpy.mockRestore(); cfg.mockRestore();
      if (oldMode === undefined) delete process.env.ELANOUS_LLM_MODE; else process.env.ELANOUS_LLM_MODE = oldMode;
      if (oldRoot === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = oldRoot;
    }
  },
}];
