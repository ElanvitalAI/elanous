// The existing supervisor proof drives the live tick against isolated fake ports, including the
// 200+5 budget, aged entries, priority and KPI. Also exercise literal contract-gap descriptions.
import { simWorldScenarios as proof } from '../supervisors/GOAL-JUDGE-SIGN-BUDGET-REFUSAL-CACHE-PROOF.js';
import { settlementGaps, type GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';

const contract: GoalContract = {
  contract: 'goal-contract@1', sim: { device: 'judge', status: 'exists' },
  core: [{ id: 'C7', claim: 'a scene passes', security4: 'none', proof: { kind: 'sim', ref: 'judge/MISSING-SCENE', status: 'exists' } }],
  edges: [], universe: [],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-SIGN-BUDGET-REFUSAL-CACHE',
  title: 'Judge carries unchanged refusals and prioritizes new inputs',
  async run(ctx) {
    const result = await proof[0]!.run(ctx);
    if (!result.ok) return result;
    const evidence = { passedProofs: new Set<string>() };
    const core = settlementGaps(contract, evidence, 'core');
    const sim = settlementGaps(contract, evidence, 'sim');
    if (JSON.stringify(core) !== JSON.stringify(['C7 sim judge/MISSING-SCENE']) ||
        JSON.stringify(sim) !== JSON.stringify(['C7 sim judge/MISSING-SCENE scene receipt'])) {
      return { ok: false, diff: `Missing contract items: core=${JSON.stringify(core)} sim=${JSON.stringify(sim)}` };
    }
    return { ok: true };
  },
}];
