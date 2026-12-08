import type { AcpAgent } from '../../../acp/client.js';
import { makeAcpReviewLLM } from '../../../agent-substrate/acp-reviewer.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AGY-EXEC-HANG',
  title: 'Bound the ACP initialize wait for agy reviews',
  async run(ctx) {
    for (const sample of ['stalled', 'authentication', 'ready'] as const) {
      const calls: string[] = [];
      const child = {
        async start() {
          calls.push('initialize');
          if (sample === 'stalled') await new Promise<never>(() => {});
        },
        async newSession() {
          calls.push('session');
          if (sample === 'authentication') throw new Error('Authentication required');
          return 'sim-session';
        },
        async prompt(_session, _blocks, update) {
          calls.push('prompt');
          update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Review complete.' } });
          return { stopReason: 'end_turn' };
        },
        async stop() { calls.push('stop'); },
      } satisfies Pick<AcpAgent, 'start' | 'newSession' | 'prompt' | 'stop'>;
      const outcome = await makeAcpReviewLLM({
        backend: 'agy', cwd: ctx.universeRoot, createAgent: () => child as AcpAgent,
      })('Synthetic review input').catch((error: Error) => error.message);
      ctx.recorder.event('agy-review:initialize', { sample, outcome, calls });
      const expected = {
        stalled: ['ACP handshake timeout (5000ms)', 'initialize,stop'],
        authentication: ['Authentication required', 'initialize,session,stop'],
        ready: ['Review complete.', 'initialize,session,prompt,stop'],
      }[sample];
      if (outcome !== expected[0] || calls.join(',') !== expected[1]) {
        return { ok: false, diff: `Unexpected ${sample}: ${outcome} (${calls.join(',')})` };
      }
    }
    return { ok: true };
  },
}];
