// Done when: an uncontested batch claims and completes its cell without another batch.
import { join } from 'node:path';
import { activeLease, fileLeaseStore } from '../../../nexus/cell-writer-lease.js';
import { fleetDoor, loadAssignPolicy } from '../../../worker/assign.js';
import { runFleetBatch, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'GRAPH-KIND-USAGE-KPI';
const VERSION = '0.4.5';
const NOW = Date.parse('2026-12-04T00:00:00Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-BATCH-CELL-CLAIM-UNCONTESTED',
  title: 'An uncontested fleet batch claims and completes its cell',
  async run(ctx) {
    const policy = loadAssignPolicy();
    if (!policy) throw new Error('assignment policy unavailable');
    const store = fileLeaseStore(join(ctx.universeRoot, 'nexus', 'uncontested-cell-writer-leases.jsonl'));
    const door = fleetDoor({ policy, store, silenceMin: 45, now: () => NOW });
    const launches: string[] = [];
    const fleet: RunFleetBatchInput['fleet'] = {
      async spawn(req) {
        launches.push(req.goal!);
        return { ok: true, workerId: 'worker-1', driver: 'child-harness', selection: null };
      },
      async collect(id) {
        return { workerId: id, state: 'done', final: true, result: { ok: true, summary: 'done' }, tail: null,
          cleanup: { salvaged: [], removed: [id], left: [] } };
      },
      async stop() { return { ok: true, detail: 'stopped' }; },
    };
    const finished = await runFleetBatch({
      goals: [{ goal: 'batch-solo', cellId: CELL }], kind: 'child-harness', fleet, cellDoor: door, claimSeat: 'batch-solo',
      params: { version: VERSION }, host: { hostname: 'sim', totalRamMb: 16384, freeRamMb: 16384, cpus: 8, load1: 0 },
      policy: { capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, cpuPerCapsule: 1, pollMs: 1, goalTimeoutMin: 90, refuseLocalOnHq: true },
    });
    const lease = activeLease(store.read(), VERSION, CELL, NOW, 45);
    ctx.recorder.event('fleet.claim.uncontested', { state: finished.envelopes[0]?.state, launches, holder: lease?.seat ?? null });
    if (finished.envelopes[0]?.state !== 'done' || launches.join(',') !== 'batch-solo' || lease)
      return { ok: false, reason: 'uncontested claim does not complete and release', diff: JSON.stringify({ finished: finished.envelopes[0], launches, holder: lease?.seat }) };
    return { ok: true };
  },
}];
