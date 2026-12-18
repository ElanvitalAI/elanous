import { simWorldScenarios as brd } from '../elan/ELAN-SIM-PACK-BRD.js';
import { simWorldScenarios as runDoctor } from '../elan/elan-sim-pack-run-doctor.js';
import { runLandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-46081-PROOF',
  title: 'RUN-DOCTOR and BRD keep their behavior and the land tick requires a current receipt',
  async run(ctx) {
    for (const suite of [runDoctor[0]!, brd[0]!]) {
      const result = await suite.run(ctx);
      if (!result.ok) return result;
    }
    const { results, violations } = await runLandWorld(ctx.seed);
    const observed = Object.fromEntries(results.map(row => [row.id, row.actual]));
    const expected = {
      'receipt-missing': 'wait no-receipt',
      'head-moves-after-receipt': 'refuse stale-head · card TC',
      'focused-fail': 'refuse baseline-failing-focused',
      'main-moves-mid-land': 'refuse merge-conflict · card TC · landings 1',
      'clean-land': 'landed · notice 1 · rows 1',
    };
    for (const [id, value] of Object.entries(expected)) {
      if (observed[id] !== value) return { ok: false, diff: `${id}: ${observed[id]}` };
    }
    ctx.recorder.event('land-repair.receipt-decisions', expected);
    return violations.length ? { ok: false, diff: violations.join(' · ') } : { ok: true };
  },
}];
