// Done when: competing batches for GRAPH-KIND-USAGE-KPI start exactly one capsule while its lease is held.
// Done when: the other batch is refused and identifies the current lease holder.
// Done when: completing the first capsule releases the lease and a later batch can start the cell.
import { join } from 'node:path';
import { fileLeaseStore, activeLease } from '../../../nexus/cell-writer-lease.js';
import { fleetDoor, loadAssignPolicy } from '../../../worker/assign.js';
import { runFleetBatch, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-BATCH-CELL-CLAIM-DEDUPE',
  title: 'Concurrent fleet batches respect the shared board-cell lease',
  async run(ctx) {
    const policy = loadAssignPolicy();
    if (!policy) throw new Error('assignment policy unavailable');
    const now = Date.parse('2026-12-04T00:00:00Z');
    const store = fileLeaseStore(join(ctx.universeRoot, 'nexus', 'cell-writer-leases.jsonl'));
    const door = fleetDoor({ policy, store, silenceMin: 45, now: () => now });
    let unblock!: () => void;
    const held = new Promise<void>((resolve) => { unblock = resolve; });
    let started!: () => void;
    const spawned = new Promise<void>((resolve) => { started = resolve; });
    const launches: string[] = [];
    const fleet: RunFleetBatchInput['fleet'] = {
      async spawn(req) {
        launches.push(req.goal!);
        started();
        return { ok: true, workerId: `worker-${launches.length}`, driver: 'child-harness', selection: null };
      },
      async collect(id) {
        if (id === 'worker-1') await held;
        return { workerId: id, state: 'done', final: true, result: { ok: true, summary: 'done' }, tail: null,
          cleanup: { salvaged: [], removed: [id], left: [] } };
      },
      async stop() { return { ok: true, detail: 'stopped' }; },
    };
    const run = (seat: string) => runFleetBatch({
      goals: [{ goal: seat, cellId: 'GRAPH-KIND-USAGE-KPI' }], kind: 'child-harness', fleet, cellDoor: door, claimSeat: seat,
      params: { version: '0.4.5' }, host: { hostname: 'sim', totalRamMb: 16384, freeRamMb: 16384, cpus: 8, load1: 0 },
      policy: { capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, cpuPerCapsule: 1, maxParallel: 8, pollMs: 1, goalTimeoutMin: 90, refuseLocalOnHq: true },
    });
    const first = run('batch-a');
    await spawned;
    const second = await run('batch-b');
    const lease = activeLease(store.read(), '0.4.5', 'GRAPH-KIND-USAGE-KPI', now, 45);
    ctx.recorder.event('fleet.claim.contended', { launches: [...launches], second: second.envelopes[0], holder: lease?.seat });
    unblock();
    const completed = await first;
    const third = await run('batch-c');
    ctx.recorder.event('fleet.claim.released', { first: completed.envelopes[0], third: third.envelopes[0], launches });
    if (launches.slice(0, -1).join(',') !== 'batch-a' || lease?.seat !== 'BATCH-A')
      return { ok: false, reason: 'competing batches start more than one capsule', diff: JSON.stringify({ launches, holder: lease?.seat }) };
    if (second.envelopes[0]?.state !== 'refused' || !second.envelopes[0]?.summary.includes('BATCH-A'))
      return { ok: false, reason: 'competing batch is not refused with holder', diff: JSON.stringify(second.envelopes[0]) };
    if (completed.envelopes[0]?.state !== 'done' || third.envelopes[0]?.state !== 'done' || launches.join(',') !== 'batch-a,batch-c')
      return { ok: false, reason: 'completed batch does not release cell for later batch', diff: JSON.stringify({ completed: completed.envelopes, third: third.envelopes, launches }) };
    return { ok: true };
  },
}];
