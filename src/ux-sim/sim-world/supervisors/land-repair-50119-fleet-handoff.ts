import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, type FleetDriver } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';

export async function fleetHandoffEvidence(root: string) {
  const store = new WorkerRegistryStore(':memory:');
  const calls: string[] = [];
  const subagent: FleetDriver = {
    id: 'subagent',
    async spawn() { calls.push('subagent'); return { ref: 'l2b', registryId: 'sub:l2b', adopt: false }; },
    async collect() { return { result: { ok: false, summary: 'promotion required', promotion: { from: 'L2b', to: 'L3', reason: 'service-start', attemptBurned: false } } }; },
    async cleanup() { return { salvaged: [], removed: [], left: [{ path: '/cow', reason: 'busy' }] }; },
    async stop() { return 'stopped'; },
  };
  const child: FleetDriver = {
    id: 'child-harness',
    async spawn(input) { calls.push(`child:${input.params?.promotedFrom}:${input.params?.attemptBurned}`); return { ref: 'l3', registryId: 'capsule:l3', adopt: false }; },
    async collect() { return { result: { ok: true, summary: 'L3 done' } }; },
    async cleanup() { return { salvaged: [], removed: [], left: [{ path: '/worktree', reason: 'locked' }] }; },
    async stop() { return 'stopped'; },
  };
  try {
    const result = await runFleetBatch({
      goals: [{ id: 'handoff', goal: 'Promote capsule', isolationTags: ['verb:make', 'path:src'], files: ['src/a.ts'] }],
      kind: 'subagent', params: { repo: root }, owner: 'sim',
      fleet: createWorkerFleet({ store, drivers: [subagent, child] }),
      // source: #50119
      host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false },
    });
    const row = result.envelopes[0]!;
    return { calls, state: row.state, left: row.left, worktreesLeft: result.worktreesLeft, promotedFrom: row.promotedFrom, attemptBurned: row.attemptBurned };
  } finally { store.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-50119-FLEET-HANDOFF',
  title: 'The scene proves repaired capsule work retains both fleet handoff behaviors',
  async run(ctx) {
    const observed = await fleetHandoffEvidence(ctx.universeRoot);
    const expected = { calls: ['subagent', 'child:L2b:false'], state: 'done', left: ['/cow (busy)', '/worktree (locked)'], worktreesLeft: 2, promotedFrom: 'L2b', attemptBurned: false };
    ctx.recorder.event('fleet-handoff', { observed, expected });
    return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: 'fleet handoff changed', diff: JSON.stringify({ observed, expected }) };
  },
}];
