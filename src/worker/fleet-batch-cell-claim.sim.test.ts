// FLEET-BATCH-CELL-CLAIM-DEDUPE — sim scene (12-04 gcp4: two `eln fleet batch` runs worked GRAPH-KIND-USAGE-KPI at once).
// Through the REAL fleet (createWorkerFleet ⊕ registry) and the REAL assignment door (assign.ts fleetDoor over an in-memory
// nexus lease ledger, policy read from the repo's worker-fleet.yaml). Expected values are independent literals (rule 11).
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CellWriterLease, LeaseStore } from '../nexus/cell-writer-lease.js';
import { activeLease } from '../nexus/cell-writer-lease.js';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { fleetDoor, parseAssignPolicy } from './assign.js';
import { createWorkerFleet, type FleetDriver } from './fleet.js';
import { loadFleetBatchPolicy, runFleetBatch, type RunFleetBatchInput } from './fleet-batch.js';
import { parseGoalsText } from '../cli/fleet-cli.js';

const T0 = Date.parse('2026-12-04T03:00:00.000Z');
const SILENCE_MIN = 45; // 출처: work-pull.yaml writer.lease_min (#41991)
const HOST = { hostname: 'gcp4', totalRamMb: 32768, freeRamMb: 32768, cpus: 8, load1: 0 };

function memStore(): LeaseStore & { rows: CellWriterLease[] } {
  const rows: CellWriterLease[] = [];
  return { rows, read: () => rows, append: (r) => { rows.push(r); } };
}

function door(store: LeaseStore) {
  const { policy, errors } = parseAssignPolicy(readFileSync(join(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'), 'utf8'));
  expect(errors).toEqual([]);
  return fleetDoor({ policy: policy!, store, silenceMin: SILENCE_MIN, now: () => T0 });
}

function simDriver(spawned: string[]): FleetDriver {
  let seq = 0;
  const ticks = new Map<string, number>();
  return {
    id: 'child-harness',
    async spawn(input) { const ref = `c${++seq}`; ticks.set(ref, 3); spawned.push(input.goal!); return { ref, registryId: `capsule:${ref}`, adopt: false }; },
    async collect(ref) { const n = ticks.get(ref)! - 1; ticks.set(ref, n); return n > 0 ? { tail: 'working' } : { tail: 'done', result: { ok: true, summary: 'graph KPI wired' } }; },
    async stop() { return 'stopped'; },
    async cleanup(ref) { return { salvaged: [], removed: [`.worktrees/capsule/${ref}`], left: [] }; },
  };
}

const batchOf = (seat: string, extra: Partial<RunFleetBatchInput> & Pick<RunFleetBatchInput, 'fleet'>): RunFleetBatchInput => ({
  goals: [{ id: 'kpi', goal: 'wire graph kind usage KPI', cellId: 'GRAPH-KIND-USAGE-KPI' }],
  kind: 'child-harness', params: { repo: '/sim/repo' }, owner: 'cli', claimSeat: seat,
  host: HOST, policy: loadFleetBatchPolicy(), sleep: async () => { await Promise.resolve(); }, now: () => T0, ...extra,
});

test('goals file: «cell» and «cellId» both name the cell', () => {
  expect(parseGoalsText('[{"goal":"a","cell":"GRAPH-KIND-USAGE-KPI"},{"goal":"b","cellId":"OTHER-1"},{"goal":"c"}]')).toEqual([
    { goal: 'a', cellId: 'GRAPH-KIND-USAGE-KPI' }, { goal: 'b', cellId: 'OTHER-1' }, { goal: 'c' },
  ]);
});

test('sim: two batches race for one cell → exactly one spawns · the other is refused naming the holder', async () => {
  const leases = memStore();
  const spawned: string[] = [];
  const store = new WorkerRegistryStore(':memory:', () => new Date(T0));
  const fleet = createWorkerFleet({ store, drivers: [simDriver(spawned)] });
  const d = door(leases);
  let heldDuringRun: string | undefined;
  const watching: Pick<typeof fleet, 'spawn' | 'collect' | 'stop'> = {
    spawn: (r) => fleet.spawn(r),
    collect: async (id) => { heldDuringRun ??= activeLease(leases.rows, 'fleet', 'GRAPH-KIND-USAGE-KPI', T0, SILENCE_MIN)?.assignment?.worker; return fleet.collect(id); },
    stop: (id, why) => fleet.stop(id, why),
  };
  const [a, b] = await Promise.all([
    runFleetBatch(batchOf('fleet-batch@gcp4#101', { fleet: watching, cellDoor: d })),
    runFleetBatch(batchOf('fleet-batch@gcp4#202', { fleet: watching, cellDoor: d })),
  ]);
  store.close();
  expect(spawned).toEqual(['wire graph kind usage KPI']);
  expect(a.envelopes.map((e) => [e.id, e.state, e.summary])).toEqual([['kpi', 'done', 'graph KPI wired']]);
  expect(b.envelopes.map((e) => [e.id, e.state, e.workerId])).toEqual([['kpi', 'refused', null]]);
  // the ledger stores seats upper-cased (cell-writer-lease seatOf)
  expect(b.envelopes[0]!.summary).toBe('cell GRAPH-KIND-USAGE-KPI not claimed: GRAPH-KIND-USAGE-KPI is held by FLEET-BATCH@GCP4#101 (fleet-spawn · brain ?) since 2026-12-04T03:00:00.000Z');
  // while the capsule ran, the lease row named the spawned worker · after it ended the lease is released
  expect(heldDuringRun).toBe('capsule:c1');
  expect(activeLease(leases.rows, 'fleet', 'GRAPH-KIND-USAGE-KPI', T0, SILENCE_MIN)).toBeUndefined();
});

test('sim: a capsule that crashes (collect refused) releases the lease → a second batch then claims the cell', async () => {
  const leases = memStore();
  const d = door(leases);
  const crashed = await runFleetBatch(batchOf('fleet-batch@gcp4#301', { cellDoor: d, fleet: {
    spawn: async () => ({ ok: true, workerId: 'capsule:crash1', driver: 'child-harness', selection: null }),
    collect: async () => ({ refused: 'capsule crashed' }),
    stop: async () => ({ ok: true }),
  } as unknown as RunFleetBatchInput['fleet'] }));
  expect(crashed.envelopes.map((e) => [e.state, e.summary])).toEqual([['failed', 'capsule crashed']]);
  expect(activeLease(leases.rows, 'fleet', 'GRAPH-KIND-USAGE-KPI', T0, SILENCE_MIN)).toBeUndefined();

  const spawned: string[] = [];
  const store = new WorkerRegistryStore(':memory:', () => new Date(T0));
  const fleet = createWorkerFleet({ store, drivers: [simDriver(spawned)] });
  const next = await runFleetBatch(batchOf('fleet-batch@gcp4#302', { fleet, cellDoor: d }));
  store.close();
  expect(spawned).toEqual(['wire graph kind usage KPI']);
  expect(next.envelopes.map((e) => [e.state, e.summary])).toEqual([['done', 'graph KPI wired']]);
});

test('a cell goal without a door is refused (never runs unclaimed) · a goal without a cell runs as before', async () => {
  const spawned: string[] = [];
  const store = new WorkerRegistryStore(':memory:', () => new Date(T0));
  const fleet = createWorkerFleet({ store, drivers: [simDriver(spawned)] });
  const r = await runFleetBatch(batchOf('fleet-batch@gcp4#401', { fleet,
    goals: [{ id: 'cell', goal: 'cell goal', cellId: 'GRAPH-KIND-USAGE-KPI' }, { id: 'plain', goal: 'plain goal' }] }));
  store.close();
  expect(spawned).toEqual(['plain goal']);
  expect(r.envelopes.map((e) => [e.id, e.state, e.summary])).toEqual([
    ['cell', 'refused', 'cell GRAPH-KIND-USAGE-KPI: no assignment door — a cell goal is never run unclaimed'],
    ['plain', 'done', 'graph KPI wired'],
  ]);
});

test('two goals naming one cell in one batch share a serial lane', async () => {
  const { hotFileLanes } = await import('./fleet-batch.js');
  expect(hotFileLanes([{ id: 'x', goal: 'x', cellId: 'C-1' }, { id: 'y', goal: 'y' }, { id: 'z', goal: 'z', cellId: 'C-1' }]).map((l) => [l.lane, l.goals])).toEqual([
    ['hot:cell:C-1', ['x', 'z']], ['lane:y', ['y']],
  ]);
});
