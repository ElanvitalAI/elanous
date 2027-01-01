// LAND-REPAIR-62029 proof — run the repaired captain fanout through its shipped scenario.
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as fanoutScenes } from '../elan-organ/promise-kept-m5-captain-fanout-smart-router.js';

const SOURCE_ID = 'PROMISE-KEPT-M5-CAPTAIN-FANOUT-SMART-ROUTER';
const PROOF_ID = 'GOAL-LAND-REPAIR-62029-PROOF';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: PROOF_ID,
  title: 'PR #62029 captain fanout and smart router remain green on main',
  async run(ctx) {
    const source = fanoutScenes.find(scene => scene.id === SOURCE_ID);
    if (!source) return simWorldFailure('The #62029 captain fanout scenario is missing', SOURCE_ID);
    const result = await source.run({ ...ctx, scenarioId: PROOF_ID });
    if (!result.ok) return result;
    ctx.recorder.event('land.repair.62029.proof', { source: SOURCE_ID, ok: true });
    return { ok: true };
  },
}];
