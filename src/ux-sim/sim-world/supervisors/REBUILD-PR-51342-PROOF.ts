import { join } from 'node:path';
import { simWorldScenarios as finishes } from '../fleet/GOAL-FLEET-FINISHES-COMMIT-PROOF.js';
import { simWorldScenarios as blocked } from '../fleet/GOAL-CHILD-BLOCKED-ASKED-ONCE-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Run the real fleet-driver fixtures, not a second implementation of their assertions.
const cases = [
  [finishes, 'GOAL-FLEET-FINISHES-COMMIT-PROOF'],
  [finishes, 'GOAL-FLEET-FINISHES-COMMIT-PROOF-RED'],
  [finishes, 'GOAL-FLEET-FINISHES-COMMIT-PROOF-BLOCKED'],
  [finishes, 'GOAL-FLEET-FINISHES-COMMIT-PROOF-EXISTING-PACK'],
  [finishes, 'GOAL-FLEET-FINISHES-COMMIT-PROOF-BLOCKED-RED'],
  [finishes, 'GOAL-FLEET-FINISHES-COMMIT-PROOF-STOP-SCENE'],
  [finishes, 'GOAL-FLEET-FINISHES-COMMIT-PROOF-BODY-WRAP-FLEET-STEP'],
  [blocked, 'GOAL-CHILD-BLOCKED-ASKED-ONCE-PROOF'],
  [blocked, 'GOAL-CHILD-BLOCKED-ASKED-ONCE-PROOF-REAL-BLOCKER'],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-51342-PROOF',
  title: 'The fleet finishes a commit without a receipt and preserves blocked boundaries',
  async run(ctx) {
    for (const [scenarios, id] of cases) {
      const scenario = scenarios.find(s => s.id === id);
      if (!scenario) return simWorldFailure('missing fleet proof case', id);
      const result = await scenario.run({ ...ctx, universeRoot: join(ctx.universeRoot, id) });
      if (!result.ok) return simWorldFailure(`fleet proof case ${id} failed`, JSON.stringify(result));
    }
    return { ok: true };
  },
}];
