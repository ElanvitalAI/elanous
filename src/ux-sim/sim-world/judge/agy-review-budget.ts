import type { AcpAgent } from '../../../acp/client.js';
import { defaultAcpReviewTimeoutSec, makeAcpReviewLLM } from '../../../agent-substrate/acp-reviewer.js';
import { debug } from '../../../debug/log.js';
import { failureReasonFromLog } from '../../../kit/review-loop/index.js';
import type { SimWorldScenario } from '../types.js';

type ReviewCase = 'authentication' | 'handshake' | 'prompt' | 'completed';

function syntheticAgent(reviewCase: ReviewCase) {
  return {
    async start() {
      if (reviewCase === 'handshake') await new Promise<never>(() => {});
    },
    async newSession() {
      if (reviewCase === 'authentication') throw new Error('Authentication required');
      return 'sim-review';
    },
    async prompt(_session, _blocks, update) {
      for (let n = 0; n < 183; n++) {
        const toolCallId = `read-${n}`;
        update({ sessionUpdate: 'tool_call', toolCallId, title: 'Read file', kind: 'read', status: 'in_progress' });
        update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' });
      }
      if (reviewCase === 'prompt') return new Promise<never>(() => {});
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Review complete.' } });
      return { stopReason: 'end_turn' };
    },
    async cancel() {},
    async stop() {},
  } satisfies Pick<AcpAgent, 'start' | 'newSession' | 'prompt' | 'cancel' | 'stop'>;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AGY-REVIEW-BUDGET',
  title: 'Give agy a longer ACP prompt budget and distinguish transport failures from review activity',
  async run(ctx) {
    const timeoutSec = defaultAcpReviewTimeoutSec('agy');
    ctx.recorder.event('agy-review:budget', { timeoutSec });
    if (timeoutSec !== 600) return { ok: false, diff: `Expected a 600-second agy prompt budget, received ${timeoutSec}` };

    // PR #42146 established the failure-reason path. The board's Dec 3 sample
    // guides these four cases, with 183 read calls on the tool-heavy turn.
    const cases = [
      { name: 'authentication', event: 'error', phase: 'session-new', count: 0, reason: /^Authentication required$/ },
      { name: 'handshake', event: 'error', phase: 'initialize', count: 0, reason: /^ACP handshake timeout \(10ms\)$/ },
      { name: 'prompt', event: 'error', phase: 'prompt', count: 183, reason: /30ms·툴콜 183·허가 0·거부 0/ },
      { name: 'completed', event: 'done', phase: undefined, count: 183, reason: undefined },
    ] as const;
    const verbose = debug.isVerboseEnabled();
    debug.setVerboseEnabled(true);
    try {
      for (const sample of cases) {
        let terminal: Record<string, unknown> | undefined;
        const unregister = debug.registerSink({
          name: 'agy-review-budget',
          emit(record) {
            if (record.category === 'acp-review' && record.event === sample.event) {
              terminal = record.data as Record<string, unknown>;
            }
          },
        });
        let review: string | undefined;
        let failure: string | undefined;
        try {
          // Short deadlines exercise the actual cancellation and logging paths.
          review = await makeAcpReviewLLM({
            backend: 'agy', cwd: ctx.universeRoot, handshakeTimeoutMs: 10, timeoutMs: 30,
            createAgent: () => syntheticAgent(sample.name) as unknown as AcpAgent,
          })('Synthetic review input');
        } catch (error) {
          failure = (error as Error).message;
        } finally {
          unregister();
        }

        const reason = failureReasonFromLog(JSON.stringify({ failureReason: failure }));
        ctx.recorder.event('agy-review:outcome', {
          sample: sample.name, reason, phase: terminal?.phase, toolCalls: terminal?.toolCalls, allowed: terminal?.allowed, review,
        });
        const expectedResult = sample.reason ? reason !== null && sample.reason.test(reason) : review === 'Review complete.';
        if (!expectedResult || !terminal || terminal.toolCalls !== sample.count
            || terminal.allowed !== 0 || terminal.phase !== sample.phase) {
          return { ok: false, diff: `Unexpected ${sample.name} outcome: ${JSON.stringify({ reason, review, terminal })}` };
        }
      }
      return { ok: true };
    } finally {
      debug.setVerboseEnabled(verbose);
    }
  },
}];
