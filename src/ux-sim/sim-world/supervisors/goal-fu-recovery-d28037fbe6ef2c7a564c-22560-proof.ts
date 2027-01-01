import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { simWorldScenarios as preservedMission } from '../fleet/SPOT-MISSION-KEPT-FOR-HQ-TO-SHIP.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the actual placement → retained branch → HQ ship scenario and its literal failure checks.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...preservedMission[0]!,
  id: 'GOAL-FU-RECOVERY-D28037FBE6EF2C7A564C-22560-PROOF',
  title: 'Preserved spot mission ships with its goal title',
  async run(ctx) {
    const body = readFileSync(new URL('../../../../FU-RECOVERY-D28037FBE6EF2C7A564C-22560.pr.md', import.meta.url), 'utf8');
    const final = readFileSync(new URL('../../../../FU-RECOVERY-D28037FBE6EF2C7A564C-22560-result.md', import.meta.url), 'utf8');
    const cause = 'CAUSE: src/kit/fleet-conductor/graph-nodes.ts:7866 — a kept-at-launch spot mission with a headingless goal did not use its valid stored goal title, so the HQ ship input was refused before fetching the preserved branch.';
    assert.deepEqual([body.split('\n').includes(cause), final.split('\n').includes(cause), body.includes('Goal heading is missing; pull request creation refused.')], [true, true, true], 'W1: reproduced refusal and identical cause recorded in PR and final result');
    return await preservedMission[0]!.run(ctx);
  },
}];
