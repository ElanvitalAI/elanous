import assert from 'node:assert/strict';
import { fleetMeasuredCosts, hostBatchLimit } from '../../../kit/gate-desk/placement.js';
import type { PlacementProfile } from '../../../kit/host-readiness/contract.js';
import { bodyCostPolicy, recordBodyCost } from '../../../resource-ledger/body-cost.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { batchSlots } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';

/** An isolated ledger and host: measured admission and the pre-existing fallback boundaries. */
export function rebuildBodyCostScene(root: string) {
  const now = Date.now();
  const profile: PlacementProfile = { cpu: 'capacity', mem_gb: 'capacity', disk_gb: 'readiness', runtime: 'node', brain: true,
    body_gib: { subagent: 1, 'codex-mission': 8 }, body_cores: 1, batches_max: 100, cores_per_batch: 1 };
  const fact = { ncpu: 32, memAvailGb: 40, preemptible: true, load1: 0 };
  const limit = (p: PlacementProfile) => hostBatchLimit(p, fact, 0, 'subagent', 0, undefined, false);
  const fallback = fleetMeasuredCosts(profile, now, root);
  assert.equal(fallback.body_gib?.subagent, 1);
  const before = limit(fallback);
  const path = resourceLedgerPath(root);
  const count = bodyCostPolicy().min_samples;
  for (let i = 0; i < count; i++) recordBodyCost({ event: 'body-cost', at: new Date(now - i).toISOString(), by: 'sim', id: `sample-${i}`,
    kind: 'subagent', verb: 'work', platform: 'linux', brain: 'local', hostClass: 'worker', peakGib: 4, medianGib: 2,
    cores: 2, scratchGib: 0, durationMs: 1000, outcome: 'completed', coverage: 'process-tree' }, path);
  const measured = fleetMeasuredCosts(profile, now, root);
  assert.equal(measured.body_gib?.subagent, 4 * bodyCostPolicy().margin);
  assert.ok(limit(measured) < before, 'measured body cost reduces admission on the same host');
  assert.equal(measured.body_gib?.['codex-mission'], 8, 'an unmeasured kind keeps its policy reservation');
  const stale = fleetMeasuredCosts(profile, now + bodyCostPolicy().fresh_ms + 1, root);
  assert.equal(stale.body_gib?.subagent, 1, 'stale observations return to the policy reservation');
  const policy = { capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, cpuPerCapsule: 1, pollMs: 1, goalTimeoutMin: 90,
    refuseLocalOnHq: true, lightBodies: { kinds: ['data'], capsuleRssMb: 450 } };
  const host = { hostname: 'worker', totalRamMb: 64 * 1024, freeRamMb: 900, cpus: 18, load1: 88 };
  assert.equal(batchSlots(host, policy, null, 'data').slots, 2, 'available RAM is not reserved twice');
  assert.equal(batchSlots({ ...host, totalRamMb: null }, policy, null, 'data').slots, 0, 'unknown total still reserves OS RAM');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-50065-PROOF', title: 'Measured fleet admission and fallback boundaries',
  async run(ctx) { rebuildBodyCostScene(ctx.universeRoot); return { ok: true }; },
}];
