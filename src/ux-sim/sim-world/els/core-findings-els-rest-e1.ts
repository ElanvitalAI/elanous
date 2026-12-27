// Keep the shipped ELS contracts green together through their real scenario doors.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';
import { simWorldScenarios as gitLabelScenarios } from './git-label-storm.js';
import { simWorldScenarios as deliveredScenarios } from './core-findings-els-rest-c1.js';
import { simWorldScenarios as fleetRepairScenarios } from '../supervisors/GOAL-FLEET-REPAIR-CAPSULE-SHAPE-PROOF.js';
import { simWorldScenarios as poolAssignScenarios } from '../supervisors/pool-assign-picks-busy-hand.js';

const REQUIRED = [
  ['els/SIDE-GIT-LABEL-STORM', gitLabelScenarios],
  ['supervisors/GOAL-FLEET-REPAIR-CAPSULE-SHAPE-PROOF', fleetRepairScenarios],
  ['supervisors/POOL-ASSIGN-PICKS-BUSY-HAND', poolAssignScenarios],
  ['els/CORE-FINDINGS-ELS-REST-C1', deliveredScenarios],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-ELS-REST-E1',
  title: 'Existing ELS checks remain enforced without widening behavior',
  async run(ctx) {
    const results: Record<string, boolean> = {};
    for (const [id, scenarios] of REQUIRED) {
      const scenarioId = id.slice(id.indexOf('/') + 1);
      const scenario = scenarios.find(candidate => candidate.id === scenarioId);
      if (!scenario) return simWorldFailure(`missing scenario ${id}`, `missing scenario ${id}`);
      const universeRoot = join(ctx.universeRoot, scenarioId);
      mkdirSync(universeRoot, { recursive: true });
      const outcome: SimWorldScenarioOutcome = await scenario.run({ ...ctx, scenarioId, universeRoot });
      ctx.recorder.event('preserved-scene', { name: scenarioId, ok: outcome.ok });
      results[id] = outcome.ok === true;
      if (outcome.ok !== true) {
        return simWorldFailure(`preserved scenario failed ${id}`, outcome.diff ?? outcome.reason ?? 'unknown');
      }
    }
    ctx.recorder.event('core-findings-els-rest-e1', {
      required: Object.keys(results),
      allPreserved: results['els/SIDE-GIT-LABEL-STORM'] === true
        && results['supervisors/GOAL-FLEET-REPAIR-CAPSULE-SHAPE-PROOF'] === true
        && results['supervisors/POOL-ASSIGN-PICKS-BUSY-HAND'] === true
        && results['els/CORE-FINDINGS-ELS-REST-C1'] === true,
    });
    return { ok: true };
  },
}];
