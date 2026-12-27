// SCENE-LOOKS-RAIL-ASKS-AFTER-ROLLBACK-REST-REMAINING — Rail asks after rollback full path and delivered canary order proof.
// Drives the exact rollback proof and delivered spot harvest-order proof exported by
// supervisors/GOAL-FLEET-CANARY-AFTER-RAIL-PROOF under ctx.universeRoot with literal contract assertions for C1, E1, and U1.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import {
  runDeliveredSpotHarvestOrderProof,
  runRailAsksAfterRollbackProof,
  simWorldScenarios as targetSupervisors,
} from './GOAL-FLEET-CANARY-AFTER-RAIL-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const EXPECTED_ROLLBACK_EVENT = {
  auto: {
    initialInstalled: 1,
    failedWrites: 0,
    councilStateAfterRollback: 'rolledBack',
    openAfterRollback: 0,
    repairCards: 1,
    repairInstalled: true,
  },
  manual: {
    initialInstalled: 1,
    rollbackRc: 0,
    repeatRollbackRc: 0,
    missingPrevRollbackRc: 2,
    councilStateAfterRollback: 'rolledBack',
    openAfterRollback: 0,
    repairCards: 1,
    repairInstalled: true,
  },
  failures: 0,
} as const;

const EXPECTED_DELIVERED_HARVEST_ORDER = ['implement', 'repair', 'repair'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SCENE-LOOKS-RAIL-ASKS-AFTER-ROLLBACK-REST-REMAINING',
    title: 'Rail asks after rollback full path and delivered canary order proof',
    async run(ctx) {
      const target = targetSupervisors[0];
      assert.ok(target, 'C1: expected supervisors/GOAL-FLEET-CANARY-AFTER-RAIL-PROOF to remain registered');
      assert.equal(target.id, 'GOAL-FLEET-CANARY-AFTER-RAIL-PROOF', 'C1: target supervisor scenario id');

      const observed: Array<{ readonly kind: string; readonly data: Readonly<Record<string, unknown>> | undefined }> = [];
      const recorder = {
        event(kind: string, data?: Readonly<Record<string, unknown>>) {
          observed.push({ kind, data });
          ctx.recorder.event(kind, data);
        },
      };

      // C1 + U1 + E1: exercise both rollback paths and the delivered spot canary harvest order in isolated subdirs.
      const [rollback, delivered] = await Promise.all([
        runRailAsksAfterRollbackProof(join(ctx.universeRoot, 'rail-asks-after-rollback'), recorder),
        runDeliveredSpotHarvestOrderProof(join(ctx.universeRoot, 'spot'), recorder),
      ]);
      if (rollback.failures.length > 0) {
        return simWorldFailure(`C1/U1 rollback checks failed: ${rollback.failures.join(' · ')}`);
      }
      const rollbackEvent = observed.find(entry => entry.kind === 'rail-asks-after-rollback');
      assert.ok(rollbackEvent, 'C1/U1: expected rail-asks-after-rollback event');
      assert.deepEqual(rollbackEvent.data, EXPECTED_ROLLBACK_EVENT, 'C1/U1: expected literal rollback event summary');

      // E1: the already-delivered piece of SCENE-LOOKS-RAIL-ASKS-AFTER-ROLLBACK stays pinned.
      assert.deepEqual(delivered.order, EXPECTED_DELIVERED_HARVEST_ORDER, 'E1: expected delivered spot canary harvest order');
      assert.ok(observed.some(entry => entry.kind === 'spot'), 'E1: expected spot event from delivered canary scene');

      ctx.recorder.event('scene-looks.rail-asks-after-rollback.remaining', {
        targetScene: 'supervisors/GOAL-FLEET-CANARY-AFTER-RAIL-PROOF',
        rollbackEvent: 'rail-asks-after-rollback',
        deliveredHarvestOrder: EXPECTED_DELIVERED_HARVEST_ORDER,
      });
      return { ok: true };
    },
  },
];
