// Drive the remote batch reader and the harvest naming policy with synthetic batch output.
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { causeOf, loadCausePolicy, nameFailures } from '../../../kit/fleet-conductor/failure-causes.js';
import { readFleetBatchExit } from '../../../kit/fleet-conductor/remote-fleet-batch.js';
import type { GoalOutcome } from '../../../kit/fleet-conductor/execution-yield.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-A41F1CDC-11080-1-PROOF',
  title: 'Remote batch failures require host-loss evidence',
  async run(ctx) {
    try {
      mkdirSync(ctx.universeRoot, { recursive: true });
      const path = join(ctx.universeRoot, 'failure-causes.yaml');
      copyFileSync('graphs/policies/fleet-failure-causes.yaml', path);
      const policy = loadCausePolicy(path);
      const exit = readFleetBatchExit('FLEET_BATCH_EXIT 87\ndiagnostic from batch');
      assert.deepEqual(exit, { died: 'remote batch exit 87 without a usable outcome: diagnostic from batch' }, 'exit and diagnostic preserved');
      if (typeof exit === 'string') throw new Error('batch unexpectedly returned an outcome');
      const row: GoalOutcome = { goal: 'G', class: 'lost', failureClass: 'environment', reason: exit.died, wallMin: 0, peakRssMb: 0, body: 'child-harness' };
      nameFailures([row], policy);
      assert.equal(row.cause, 'unnamed', 'generic exit must not claim host loss');
      assert.equal(row.reason, 'remote batch exit 87 without a usable outcome: diagnostic from batch');
      assert.equal(causeOf({ class: 'environment', reason: 'unexplained failure' }, policy).cause, 'unnamed', 'environment alone is not host loss');
      assert.equal(causeOf({ class: 'lost', reason: 'host lost before envelope' }, policy).cause, 'host-lost', 'explicit host loss');
      ctx.recorder.event('batch-failure-named', { cause: row.cause, reason: row.reason });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
