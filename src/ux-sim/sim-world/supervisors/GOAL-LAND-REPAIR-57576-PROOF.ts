import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as coreFindings } from './core-findings-kit-stage-slots.js';
import { simWorldScenarios as failStruct99 } from '../ops/fail-struct-bd4828b3acf1e576f60d-99.js';
import { simWorldScenarios as proactiveGreen } from './GOAL-REVIEW-LOOP-PROACTIVE-GREEN-REQUEST-PROOF.js';

// Exercises the merged kit-stage-slots / review-loop scenes and a simulated landing decision for #57576.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-57576-PROOF',
  title: 'Repaired #57576 keeps stage-slots and review-loop behaviours and lands on a same-head receipt',
  async run(ctx) {
    const scenes = [
      coreFindings.find(row => row.id === 'CORE-FINDINGS-KIT-STAGE-SLOTS'),
      failStruct99.find(row => row.id === 'FAIL-STRUCT-BD4828B3ACF1E576F60D-99'),
      proactiveGreen.find(row => row.id === 'GOAL-REVIEW-LOOP-PROACTIVE-GREEN-REQUEST-PROOF'),
    ];
    for (const scene of scenes) {
      if (!scene) return simWorldFailure('missing-scene', 'expected merged scenario missing');
      const result = await scene.run(ctx);
      if (!result.ok) return result;
    }
    const head = '32b96e8998fd5eb50e7f53a059d7183098e8c7d7';
    const pr: PrInfo = {
      number: 57576,
      head,
      title: 'CORE-FINDINGS-KIT-STAGE-SLOTS repair',
      author: 'fixture',
      state: 'OPEN',
      base: 'main',
      draft: false,
      files: [
        'graphs/policies/stage-slots.yaml',
        'src/kit/fleet-conductor/graph-nodes.ts',
        'src/kit/fleet-conductor/refill.ts',
        'src/kit/review-loop/waits.ts',
        'src/kit/stage-slots/index.ts',
        'src/kit/stage-slots/live.ts',
        'src/kit/stage-slots/occupancy.ts',
        'src/kit/stage-slots/queues.ts',
      ],
    };
    const receipt: Receipt = {
      head,
      dir: ctx.universeRoot,
      rawDir: ctx.universeRoot,
      host: 'fixture',
      focused: [
        'src/kit/stage-slots/index.test.ts',
        'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-57576-PROOF.sim.test.ts',
      ],
    };
    const deps: LandDeps = {
      now: () => new Date('2026-12-27T00:00:00Z'),
      stateRoot: join(ctx.universeRoot, 'land'),
      mode: 'live',
      dry: true,
      slots: 1,
      listPrs: async () => [pr],
      prNow: async () => pr,
      receipt: (number, wanted) => number === 57576 && wanted === head ? receipt : null,
      olderReceiptHead: () => null,
      focused: () => ({ pass: 2, fail: 0 }),
      security: () => [],
      land: async () => { throw new Error('Dry tick attempted to land'); },
      post: () => {},
      record: () => {},
    };
    const tick = await tickLand(deps);
    const decision = tick.decisions[0];
    if (tick.error || tick.decisions.length !== 1 || decision?.head !== head || decision.action !== 'land') {
      return simWorldFailure(JSON.stringify({ decision, error: tick.error }), 'landing-decision');
    }
    return { ok: true };
  },
}];
