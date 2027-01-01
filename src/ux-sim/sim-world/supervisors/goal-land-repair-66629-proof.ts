import { observeToolCallContext } from '../land/repair-66629-tool-call-regression.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66629-PROOF',
  title: 'The repaired tool call retains its identity',
  async run(ctx) {
    const observed = await observeToolCallContext();
    ctx.recorder.event('tool-call-context', { observed });
    if (JSON.stringify(observed) !== JSON.stringify({ sessionId: 'session-example', toolCallId: 'call-example' })) {
      return simWorldFailure(`Unexpected tool call context: ${JSON.stringify(observed)}`, 'tool call context lost');
    }
    return { ok: true };
  },
}];
