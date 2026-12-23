import { spawnSync } from 'node:child_process';
import { simWorldScenarios as original } from './GOAL-SEAT-ASSIGN-ALERTS-TO-ASSIGNER-PROOF.js';
import type { SimWorldScenario } from '../types.js';

// The existing row proof exercises C1/E1/U1. The additional regression tests each
// drive the shipped COS/DSP tick against their own message ledger, not a model of it.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SEAT-ASSIGN-ALERTS-TO-ASSIGNER-REPAIR',
  title: 'Successive overdue assignments and a late reply at the COS/DSP doors',
  async run(ctx) {
    const rows = await original[0]!.run(ctx);
    if (!rows.ok) return rows;
    const result = spawnSync(process.execPath, ['test',
      'src/loop-agent/v3/seat-assign-two-ticks.test.ts',
      'src/loop-agent/v3/seat-assign-same-hand.test.ts',
      'src/loop-agent/bodies/seat-assign-late-reply.test.ts',
      'src/loop-agent/bodies/seat-assign-reply-during-tick.test.ts',
    ], { encoding: 'utf8', timeout: 30_000 });
    ctx.recorder.event('repair-regressions', { seed: ctx.seed, status: result.status, output: result.stdout + result.stderr });
    return result.status === 0 ? { ok: true } : { ok: false, reason: 'repair-regressions', diff: (result.stdout + result.stderr).slice(-4000) };
  },
}];
