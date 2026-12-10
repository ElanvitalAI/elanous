// Done when: competing batches start exactly one capsule and the second is refused with the holder.
import { join } from 'node:path';
import { activeLease, fileLeaseStore } from '../../../nexus/cell-writer-lease.js';
import { fleetDoor, loadAssignPolicy } from '../../../worker/assign.js';
import { runFleetBatch, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'GRAPH-KIND-USAGE-KPI';
const VERSION = '0.4.5';
const NOW = Date.parse('2026-12-04T00:00:00Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-BATCH-CELL-CLAIM-COMPETING',
  title: 'A competing fleet batch is refused while the first lease is held',
  async run(ctx) {
    const policy = loadAssignPolicy();
    if (!policy) throw new Error('assignment policy unavailable');
    const store = fileLeaseStore(join(ctx.universeRoot, 'nexus', 'competing-cell-writer-leases.jsonl'));
    const door = fleetDoor({ policy, store, silenceMin: 45, now: () => NOW });
    let unblock!: () => void;
    const held = new Promise<void>((resolve) => { unblock = resolve; });
    const launches: string[] = [];
    const fleet: RunFleetBatchInput['fleet'] = {
      async spawn(req) {
        launches.push(req.goal!);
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
      goals: [{ goal: seat, cellId: CELL }], kind: 'child-harness', fleet, cellDoor: door, claimSeat: seat,
      params: { version: VERSION }, host: { hostname: 'sim', totalRamMb: 16384, freeRamMb: 16384, cpus: 8, load1: 0 },
      policy: { capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, cpuPerCapsule: 1, pollMs: 1, goalTimeoutMin: 90, refuseLocalOnHq: true },
    });
    const first = run('batch-a');
    await new Promise<void>((resolve) => setImmediate(resolve));
    const second = await run('batch-b');
    const lease = activeLease(store.read(), VERSION, CELL, NOW, 45);
    ctx.recorder.event('fleet.claim.competing', { launches: [...launches], second: second.envelopes[0], holder: lease?.seat });
    unblock();
    await first;
    if (launches.join(',') !== 'batch-a' || lease?.seat !== 'BATCH-A'
      || second.envelopes[0]?.state !== 'refused' || !second.envelopes[0].summary.includes('BATCH-A'))
      return { ok: false, reason: 'competing batch is not refused with the holder', diff: JSON.stringify({ launches, holder: lease?.seat, second: second.envelopes[0] }) };
    return { ok: true };
  },
}];
