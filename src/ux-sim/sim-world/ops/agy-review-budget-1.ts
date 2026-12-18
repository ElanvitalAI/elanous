import type { AcpAgent } from '../../../acp/client.js';
import { makeAcpReviewLLM } from '../../../agent-substrate/acp-reviewer.js';
import { debug } from '../../../debug/log.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AGY-REVIEW-BUDGET-1',
  title: 'Count actual ACP reviewer calls independently of granted permissions',
  async run(ctx) {
    const verbose = debug.isVerboseEnabled();
    const reports: Record<string, unknown>[] = [];
    const unregister = debug.registerSink({
      name: 'agy-review-budget-1',
      emit(record) {
        if (record.category === 'acp-review' && record.event === 'done') {
          reports.push(record.data as Record<string, unknown>);
        }
      },
    });
    try {
      debug.setVerboseEnabled(true);
      for (const sample of [
        { name: 'unused grant', request: true, ids: [], calls: 0, allowed: 1 },
        { name: 'automatic reads', request: false, ids: ['read-a', 'read-b'], calls: 2, allowed: 0 },
        { name: 'text only', request: false, ids: [], calls: 0, allowed: 0 },
      ]) {
        const review = await makeAcpReviewLLM({
          backend: 'agy', cwd: ctx.universeRoot,
          createAgent: ({ permissionApprover }) => ({
            async start() {},
            async newSession() { return 'sim-review'; },
            async prompt(sessionId, _blocks, update) {
              if (sample.request && !await permissionApprover?.({
                backendId: 'agy', sessionId, title: 'Read file', kind: 'read', options: [],
              })) throw new Error('Expected read permission to be granted');
              for (const toolCallId of sample.ids) {
                update({ sessionUpdate: 'tool_call', toolCallId, title: 'Read file', kind: 'read', status: 'in_progress' });
                update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' });
              }
              update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Review complete.' } });
              return { stopReason: 'end_turn' };
            },
            async stop() {},
          } satisfies Pick<AcpAgent, 'start' | 'newSession' | 'prompt' | 'stop'>) as unknown as AcpAgent,
        })('Review this change');
        const report = reports.shift();
        ctx.recorder.event('agy-review:done', { sample: sample.name, review, ...report });
        if (review !== 'Review complete.' || report?.toolCalls !== sample.calls || report.allowed !== sample.allowed) {
          return { ok: false, diff: `${sample.name}: expected ${sample.calls} calls and ${sample.allowed} grants, got ${JSON.stringify({ review, report })}` };
        }
      }
      return { ok: true };
    } finally {
      unregister();
      debug.setVerboseEnabled(verbose);
    }
  },
}];
