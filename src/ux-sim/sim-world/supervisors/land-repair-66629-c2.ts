import { readFileSync } from 'node:fs';
import { observeToolCallContext } from '../land/repair-66629-tool-call-regression.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-66629-C2',
  title: 'The gate result and repair boundary are recorded',
  async run(ctx) {
    const observed = await observeToolCallContext();
    const observation = JSON.parse(readFileSync(new URL('../../worlds/expect/land/repair-66629-gate-observation.json', import.meta.url), 'utf8'));
    ctx.recorder.event('repair-boundary', { observed, observation });
    if (JSON.stringify(observed) !== JSON.stringify({ sessionId: 'session-example', toolCallId: 'call-example' })) {
      return simWorldFailure(`Unexpected tool call context: ${JSON.stringify(observed)}`, 'tool call context lost');
    }
    if (observation.gate !== 'changed-typecheck' || observation.result !== 'passed' || observation.requiredSourceOutsideCell !== 'src/session-runtime/index.ts') {
      return simWorldFailure('Gate result or repair boundary differs from the observation.', 'gate observation mismatch');
    }
    return { ok: true };
  },
}];
