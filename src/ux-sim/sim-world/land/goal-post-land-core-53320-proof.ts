// A completed split keeps its answer for HQ without keeping the host's seat.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, runConductorNode, takesSlot, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import { noHqBatchResult } from '../worker/fleet-decompose.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-53320-PROOF', title: 'A rejected split does not hold a completed host seat',
  async run(ctx) {
    const now = new Date('2026-12-24T04:20:00Z'), id = 'ENT-LEDGER-UNIFY';
    const answer = (await noHqBatchResult(ctx.random)).batch;
    let reads = 0, refusals = 0;
    const r = rig(join(ctx.universeRoot, 'conductor'), 'WAITING', () => false, {
      readBatch: () => { reads++; return answer; },
      cellAdd: () => { refusals++; return false; },
      cellRefusal: () => 'board unavailable', boardPredecessors: () => true,
      crossStatus: () => new Map([[id, 'open']]),
    });
    r.hosts = ['host-a'];
    const d = r.d(now), path = join(r.dir, 'ledger.json');
    const l = JSON.parse(readFileSync(path, 'utf8')) as Ledger;
    l.goals[id] = { ...l.goals.WAITING!, id, title: id, status: 'placed', batch: 'old', host: 'host-a' };
    l.batches.old = { id: 'old', host: 'host-a', goals: [id], at: now.toISOString(), state: 'placed', account: null, executionPath: 'capsule', hostClass: 'local' };
    writeFileSync(path, JSON.stringify(l));
    await runConductorNode('harvest', d);
    const first = readLedger(d), firstRefusals = refusals;
    await runConductorNode('harvest', d);
    await runConductorNode('place', d);
    const end = readLedger(d);
    const got = { pending: !!first.batches.old?.splitPending, seat: takesSlot(first.batches.old!), retried: refusals > firstRefusals, reads, waiting: end.goals.WAITING?.status, host: end.goals.WAITING?.host, launches: r.launches.length };
    ctx.recorder.event('split-seat', got);
    const want = { pending: true, seat: false, retried: true, reads: 1, waiting: 'placed', host: 'host-a', launches: 1 };
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'rejected split held the host seat or was not retried', diff: JSON.stringify({ got, want }) };
  },
}];
