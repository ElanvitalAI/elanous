import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as existingScenarios } from './GOAL-FLEET-LEAD-ELAN-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-289B1AD3321EE0DEBEED-REST-REMAINING',
  title: 'Fleet lead proof remains green through the original scenario',
  async run(ctx) {
    const existing = existingScenarios.find(s => s.id === 'GOAL-FLEET-LEAD-ELAN-PROOF');
    if (!existing) return simWorldFailure('Original fleet lead scenario is missing', 'C1 and E1 failed');
    const result = await existing.run({ ...ctx, scenarioId: 'GOAL-FLEET-LEAD-ELAN-PROOF' });
    if (!result.ok) return result;
    ctx.recorder.event('recovery.original-scenario-passed', { scenarioId: 'GOAL-FLEET-LEAD-ELAN-PROOF' });
    return { ok: true };
  },
}];
