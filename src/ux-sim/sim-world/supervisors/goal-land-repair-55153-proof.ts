import { simWorldScenarios as corefixScenarios } from '../elan-organ/corefix-49909.js';
import { createSubagentFleetDriver } from '../../../worker/fleet-subagent.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const corefixScenario = corefixScenarios.find((scenario) => scenario.id === 'COREFIX-49909');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-55153-PROOF',
  title: 'Prove the repaired static-review module loads through the fleet entrypoint',
  async run(ctx) {
    if (typeof createSubagentFleetDriver !== 'function') {
      return simWorldFailure('fleet entrypoint export is unavailable', 'fleet-subagent must load its static-review dependency');
    }
    if (!corefixScenario) {
      return simWorldFailure('COREFIX-49909 scenario is unavailable', 'the existing fleet L1 regression scene must be present');
    }
    const result = await corefixScenario.run(ctx);
    if (!result.ok) return result;
    ctx.recorder.event('subagent.static-review.loaded', {
      entrypoint: 'src/worker/fleet-subagent.ts',
      dependency: 'src/worker/subagent-static-review.ts',
      scenario: corefixScenario.id,
    });
    return { ok: true };
  },
}];
