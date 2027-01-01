import { preflightBatchGoal } from '../../../worker/fleet-batch-preflight.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simWorldScenarios as splitScenes } from '../fleet/split-piece-gets-its-test.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-29EDD6C57F45F1655CE1-19837-PROOF',
  title: 'The recorded scene-only split piece passes launch preflight',
  async run(ctx) {
    const id = 'LAND-WINDOW-CLOSED-REST-REMAINING-REST-REMAINING-1';
    const path = 'src/ux-sim/sim-world/supervisors/land-window-policy-evidence.ts';
    const contract = simCellContract(id);
    const now = new Date('2026-12-30T09:00:00.000Z');
    const check = (files: string[]) => preflightBatchGoal({ id, goal: 'Implement the scene', files, contract }, ctx.universeRoot, now).error;
    const actual = check([path]);
    const mixed = check([path, 'src/example/product.ts']);
    ctx.recorder.event('recovery.preflight', { actual, mixed });
    if (actual !== null) return { ok: false, reason: 'recorded scene-only piece refused', diff: String(actual) };
    const expected = 'goal lint (test-file): code goal declares no *.test.* file — the land train refuses it «no-focused-stage»; add the test file(s) to newFiles/files (code: src/example/product.ts · src/ux-sim/sim-world/supervisors/land-window-policy-evidence.ts)';
    if (mixed !== expected) return { ok: false, reason: 'mixed product code must still be refused', diff: String(mixed) };
    // Drive the real conductor split/write and worker preflight using its synthetic board.
    const split = splitScenes.find(s => s.id === 'SPLIT-PIECE-GETS-ITS-TEST');
    if (!split) return { ok: false, reason: 'split scene missing', diff: 'expected SPLIT-PIECE-GETS-ITS-TEST' };
    const result = await split.run(ctx);
    if (!result.ok) return result;
    return { ok: true };
  },
}];
