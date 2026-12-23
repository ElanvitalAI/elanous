import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { machineTrigger } from '../../../res-graphs/machine-trigger.js';
import { nodeFacts } from '../../../res-graphs/spot-workers.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { justifyExpansion } from './GOAL-MACHINE-LIFECYCLE-SCALE-OUT-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export async function scene(root: string) {
  const w = spotWorld(root, { stageSlots: () => ({ stages: { test: { queueDepth: 4, localRoom: 0, lane: { roomAll: 0 } } } }) });
  try {
    const d = w.deps();
    const calls: string[] = [];
    for (const [key, value] of Object.entries({ max_fixed_gate: 3, max_fixed_test_shard: 3, cooldown_min: 5, demand_threshold: 1 })) {
      const result = await setOpsValue({ key: 'machine-lifecycle.yaml#' + key, value, by: 'GUARDIAN', why: 'SimKit' }, { stateRoot: root });
      assert.equal(result.ok, true);
    }
    d.machineScale = { stateRoot: root, world: () => ({ hosts: [] }), doors: () => ({
      async provision() { calls.push('provision'); return 'fixed-sim'; }, async join() {}, async verify() { return true; },
      live() {}, withdraw() {}, busy: () => false, retire() {}, async deleteDevice() {}, async terminate() {}, async reuse() {}, escalate() {},
    }) };
    justifyExpansion(d, root, 'test');
    await nodeFacts(d, true);
    const request = join(root, 'machine-lifecycle/scale-request.json');
    const previous = readFileSync(request, 'utf8');
    mkdirSync(join(root, 'host-readiness'), { recursive: true });
    writeFileSync(join(root, 'host-readiness/last.json'), '{"results":[]}');
    d.rosterSampleMin = () => { throw Error('spend source unavailable'); };
    const result = await machineTrigger({ input: { stage: 'live', vars: { stateRoot: root, seatState: d.seatState } } }, false, d, () => []);
    assert.equal(readFileSync(request, 'utf8'), previous);
    assert.deepEqual(calls, []);
    assert.equal(result.outcome, 'fail');
    assert.equal(result.scaleError, 'Scale-out refused: demand or spend refresh failed');
    return { outcome: result.outcome, reason: result.scaleError, launches: calls.length };
  } finally { w.restoreEnv(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-50484-PROOF', title: 'A failed spend refresh refuses fixed capacity with a reason',
  async run(ctx) { ctx.recorder.event('scale.refresh-failed', await scene(ctx.universeRoot)); return { ok: true }; },
}];
