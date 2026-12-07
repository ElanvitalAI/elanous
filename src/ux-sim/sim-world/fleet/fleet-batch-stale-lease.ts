// Done when: retrying the same sub-cell goal is refused while its batch holder is alive,
// then relaunches after its holder exits, even with no assignment metadata or worker census.
import { join } from 'node:path';
import { acquireLease, fileLeaseStore } from '../../../nexus/cell-writer-lease.js';
import { fleetDoor, loadAssignPolicy, releaseStale } from '../../../worker/assign.js';
import { loadFleetBatchPolicy, runFleetBatch, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-BATCH-STALE-LEASE',
  title: 'Retry a decomposed fleet goal after its lease holder exits',
  async run(ctx) {
    const policy = loadAssignPolicy();
    if (!policy) throw new Error('assignment policy unavailable');
    const now = Date.parse('2026-12-07T00:00:00Z');
    const store = fileLeaseStore(join(ctx.universeRoot, 'nexus', 'cell-writer-leases.jsonl'));
    const cell = 'PARENT-SUB-1';
    const version = '0.4.7';
    const host = 'sim';
    const silenceMin = 45; // Source: work-pull.yaml writer.lease_min
    acquireLease(store, { version, cell, seat: 'fleet-batch@sim#101', worktree: '', head: 'unknown', nowMs: now }, silenceMin);
    const door = fleetDoor({ policy, store, silenceMin, now: () => now });
    let holderExited = false;
    const liveness = { host, isGone: (pid: number) => pid === 101 && holderExited };
    const launches: string[] = [];
    const fleet: RunFleetBatchInput['fleet'] = {
      async spawn(req) {
        launches.push(req.goal!);
        return { ok: true, workerId: 'retried-worker', driver: 'child-harness', selection: null };
      },
      async collect(id) {
        return { workerId: id, state: 'done', final: true, result: { ok: true, summary: 'done' }, tail: null,
          cleanup: { salvaged: [], removed: [], left: [] } };
      },
      async stop() { return { ok: true, detail: 'stopped' }; },
    };
    const retry = () => runFleetBatch({
      goals: [{ id: 'sub-1#1', goal: 'Implement sub-cell one', cellId: cell, parent: 'PARENT' }],
      kind: 'child-harness', fleet, cellDoor: door, claimSeat: 'fleet-batch@sim#102', params: { version },
      host: { hostname: host, totalRamMb: 16384, freeRamMb: 16384, cpus: 8, load1: 0 },
      policy: loadFleetBatchPolicy(),
    });
    const beforeExit = releaseStale(store, null, now, policy, liveness);
    const refused = (await retry()).envelopes[0];
    ctx.recorder.event('fleet.batch.holder-alive', { closed: beforeExit.length, state: refused?.state, launches: launches.length });
    if (beforeExit.length || refused?.state !== 'refused' || !refused.summary.includes('FLEET-BATCH@SIM#101') || launches.length) {
      return { ok: false, reason: 'a live holder must retain its lease', diff: JSON.stringify(refused) };
    }
    holderExited = true;
    const closed = releaseStale(store, null, now, policy, liveness).map((s) => ({ seat: s.lease.seat, cell: s.lease.cell, why: s.why }));
    const finished = (await retry()).envelopes[0];
    ctx.recorder.event('fleet.batch.holder-exited', { closed, goalId: finished?.id, state: finished?.state, launches });
    if (closed.length !== 1 || closed[0]?.cell !== cell || closed[0]?.why !== 'holder-gone'
      || finished?.id !== 'sub-1#1' || finished.state !== 'done' || launches.join(',') !== 'Implement sub-cell one') {
      return { ok: false, reason: 'a dead holder must release the cell for the same goal ID', diff: JSON.stringify({ closed, finished, launches }) };
    }
    return { ok: true };
  },
}];
