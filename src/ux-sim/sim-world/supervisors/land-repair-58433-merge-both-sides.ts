// Exercise both delivered proof paths through their real simulated devices.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { runDeliveredSpotHarvestOrderProof, runRailAsksAfterRollbackProof } from './GOAL-FLEET-CANARY-AFTER-RAIL-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-58433-MERGE-BOTH-SIDES',
  title: 'Fleet canary merge retains both sides',
  async run(ctx) {
    const [rollback, delivered] = await Promise.all([
      runRailAsksAfterRollbackProof(join(ctx.universeRoot, 'rollback'), ctx.recorder),
      runDeliveredSpotHarvestOrderProof(join(ctx.universeRoot, 'spot'), ctx.recorder),
    ]);
    assert.deepEqual(rollback.failures, []);
    assert.deepEqual(rollback.summary, {
      auto: { outerLaunches: 2, initialInstalled: 1, failedWrites: 0, councilStateAfterRollback: 'rolledBack', openAfterRollback: 0, repairCards: 1, repairInstalled: true },
      manual: { outerLaunches: 2, initialInstalled: 1, rollbackRc: 0, repeatRollbackRc: 0, missingPrevRollbackRc: 2, councilStateAfterRollback: 'rolledBack', openAfterRollback: 0, repairCards: 1, repairInstalled: true },
      failures: 0,
    });
    assert.deepEqual(delivered.order, ['implement', 'repair', 'repair']);
    return { ok: true };
  },
}];
