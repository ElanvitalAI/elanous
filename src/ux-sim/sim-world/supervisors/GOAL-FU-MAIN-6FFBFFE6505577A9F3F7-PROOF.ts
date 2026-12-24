import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runMission } from '../fleet/fleet-relay-mission-yield.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const testFile = 'src/ux-sim/sim-world/supervisors/GOAL-RELAY-MISSION-NO-COMMIT-NUDGE-PROOF.test.ts';
const root = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-6FFBFFE6505577A9F3F7-PROOF',
  title: 'The original relay mission test passes and distinguishes a retryable wait from a final refusal',
  async run(ctx) {
    ctx.recorder.step('Run the original failing test');
    const test = spawnSync('bun', ['test', testFile], { cwd: root, encoding: 'utf8', timeout: 120_000 });
    const output = `${test.stdout ?? ''}\n${test.stderr ?? ''}`;
    if (test.error || test.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure(`bun test ${testFile}: status=${test.status}, error=${String(test.error ?? '')}\n${output.slice(-3000)}`, 'Original test did not pass');
    }
    ctx.recorder.step('Check retryable and final refusal independently');
    // The kernel's universe name contains '@', which is deliberately rejected by safeShipRepo.
    const missionRoot = mkdtempSync(join(tmpdir(), 'relay-proof-'));
    try {
      const waiting = await runMission(join(missionRoot, 'retryable'), 'ship-wait');
      assert.equal(waiting.status, 'running', `waiting: ${waiting.error}`);
      assert.equal(waiting.error, undefined);
      assert.deepEqual(waiting.shipments, []);
      assert.deepEqual(waiting.waits, [20000, 40000]);
      assert.equal(waiting.pending?.state, 'waiting');
      assert.equal(waiting.pending?.attempts, 3);
      assert.equal(waiting.pending?.repo, waiting.gitDir);
      assert.match(String(waiting.pending?.lastError), /shipment-worker-failed.*fetch:/);
      const refused = await runMission(join(missionRoot, 'refused'), 'ship-refused');
      assert.equal(refused.status, 'failed');
      assert.equal(refused.pending, null);
      assert.deepEqual(refused.shipments, []);
      assert.equal(refused.shipRepos.length, 1);
      assert.match(String(refused.error), /HQ shipment refused/);
    } catch (error) {
      return simWorldFailure(String(error).replaceAll('\n', ' '), 'Shipment behaviour regressed');
    } finally {
      rmSync(missionRoot, { recursive: true, force: true });
    }
    ctx.recorder.event('recovery.test-failure', { testFile, pass: 1, fail: 0, retryable: 'waiting', refusal: 'failed' });
    return { ok: true };
  },
}];
