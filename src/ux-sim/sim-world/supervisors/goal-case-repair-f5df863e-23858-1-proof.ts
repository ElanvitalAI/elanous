import { preflightBatchGoal } from '../../../worker/fleet-batch-preflight.js';
import { repairCellContract } from '../../../land-graph/repair-cell.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-F5DF863E-23858-1-PROOF',
  title: 'Split repairs pass the same launch door as their parent',
  async run(ctx) {
    const files = ['src/loop-agent/v3/rights-turn-kind-repair-56098.ts', 'src/ux-sim/sim-world/supervisors/land-repair-56098-c3.ts'];
    const check = (id: string) => preflightBatchGoal({ id, goal: `${id}\n\n## files\n${files.join('\n')}\n`, files, contract: repairCellContract(id, 56098, 'pregate-red') }, ctx.universeRoot).error;
    const parent = check('LAND-REPAIR-56098');
    const split = check('LAND-REPAIR-56098-2');
    const nested = check('LAND-REPAIR-56098-2-1');
    const other = check('LAND-REPAIR-56098-NO');
    ctx.recorder.event('repair.preflight', { parent, split, nested, other });
    if (parent !== null || split !== null || nested !== null) return { ok: false, reason: 'repair goal refused at launch', diff: JSON.stringify({ parent, split, nested }) };
    const expected = 'goal lint (test-file): code goal declares no *.test.* file — the land train refuses it «no-focused-stage»; add the test file(s) to newFiles/files (code: src/loop-agent/v3/rights-turn-kind-repair-56098.ts · src/ux-sim/sim-world/supervisors/land-repair-56098-c3.ts)';
    if (other !== expected) return { ok: false, reason: 'invalid repair id bypassed test-file lint', diff: String(other) };
    return { ok: true };
  },
}];
