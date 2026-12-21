import { admittedWorkers } from '../../ux-sim/sim-world/fleet/admitted-workers.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capacityAskOf, goalsWanted } from './index.js';
import { batchHostFromFact, hostBatchCapacity, hostBatchRoom, loadFleetConductorPolicy, nodePlace, nodeRead, readLedger, type ConductorDeps, type ConductorPorts } from './graph-nodes.js';
import { batchSlots, loadFleetBatchPolicy, type BatchHost } from '../../worker/fleet-batch.js';
import { parse as parseYaml } from 'yaml';

const policy = loadFleetConductorPolicy();
test('shipped conductor policy names the fallback without imposing a batch maximum', () => {
  const raw = parseYaml(readFileSync(join(import.meta.dir, '../../../graphs/policies/fleet-conductor.yaml'), 'utf8')) as { placement: Record<string, unknown> };
  expect(raw.placement.batch_goals_unmeasured).toBe(6);
  expect(raw.placement).not.toHaveProperty('batch_goals_max');
  expect(policy.placement.batchGoalsUnmeasured).toBe(6);
});

const hosts: Record<string, BatchHost> = {
  big: { hostname: 'big', cpus: 32, load1: 10, totalRamMb: 131072, freeRamMb: 120000 },
  spot: { hostname: 'spot', cpus: 18, load1: 5, totalRamMb: 131072, freeRamMb: 120000 },
  small: { hostname: 'small', cpus: 8, load1: 7, totalRamMb: 131072, freeRamMb: 120000 },
};

test('goalsWanted uses the sum of three hosts\' batch slots minus queued goals', () => {
  const slots = Object.values(hosts).map(h => batchSlots(h, loadFleetBatchPolicy()).slots);
  expect(slots).toEqual([18, 9, 1]);
  expect(goalsWanted({ hostSlots: slots, queued: 3, landsLastHour: null, landTarget: null }, policy)).toEqual({ room: 25, want: 24, deficit: null });
});

test('read records per-host slots and the unmeasured reason; placement uses each host capacity', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'room-slots-'));
  const previousLedger = process.env.RESOURCE_FACTS_LEDGER;
  try {
    // A live cap on big would move missing ahead of it. Exercise that ranking on a separate snapshot.
    const capped = join(dir, 'capped.jsonl');
    writeFileSync(capped, JSON.stringify({ event: 'slot-capacity-policy', at: '2026-12-18T05:00:00.000Z',
      writer: 'RES', policy: { kind: 'host', host: 'big', capacity: 1 } }) + '\n'); // 출처: #49007 one-slot reproduction ledger
    process.env.RESOURCE_FACTS_LEDGER = capped;
    const rank = admittedWorkers(['big', 'missing']);
    expect(rank('ta-launch', { key: 'capped', candidates: [{ host: 'big' }, { host: 'missing' }] })).toEqual(['missing', 'big']);

    // The conductor fixture has no slot leases or caps.
    process.env.RESOURCE_FACTS_LEDGER = join(dir, 'resources.jsonl');
    const launched: Array<[string, number]> = [];
    const ports = {
      hosts: admittedWorkers(['big', 'spot', 'small', 'missing'], { small: 7 / 8 }),
      batchHost: (h: string) => hosts[h] ?? null,
      preemptible: (h: string) => h === 'spot',
      throughput: () => ({ lands: null, target: null }), boards: () => [],
      accountPin: () => ({ account: null, why: 'test' }),
      launch: (h: string, _id: string, goals: readonly unknown[]) => { launched.push([h, goals.length]); return { ok: true, detail: 'ok' }; },
    } as unknown as ConductorPorts;
    const d: ConductorDeps = { dir, ports, policy, now: new Date('2026-12-06T12:00:00Z'), runId: 'test' };
    const goal = (i: number, status: string) => ({ id: `G-${i}`, version: 'v', kind: 'implement', world: 'ops', priority: 'P0', title: 't', done: 'd', route: 'goal', why: '', status, attempts: 0, at: '2026-12-06T00:00:00Z', triedHosts: [], goal: 'test' });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries([0, 1, 2].map(i => [`G-${i}`, goal(i, 'verified')])), batches: {}, pregates: {} }));
    await nodeRead(d);
    const capacity = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')).capacity;
    expect(capacity.room).toBe(30); // The small host has one slot but load 7/8 exceeds the gate limit.
    expect(capacity.hosts).toEqual([
      { host: 'big', slots: 18, limitedBy: 'cpu', batches: { cap: 5, placed: 0, left: 5 } }, { host: 'spot', slots: 9, limitedBy: 'cpu', batches: { cap: 5, placed: 0, left: 5 } }, // SPOT-HAND-FLEET-BODY: 128 GiB ÷ fleet-goal spot_gib_per_batch outgrows ⌊18 ÷ 6⌋ · batches_max bounds it
      { host: 'small', slots: 1, limitedBy: 'cpu', excluded: 'placement refused', batches: { cap: 1, placed: 0, left: 1 } },
      { host: 'missing', slots: 6, limitedBy: 'unmeasured', reason: 'host RAM, CPU or load unavailable', batches: { cap: 1, placed: 0, left: 1 } },
    ]);
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(Array.from({ length: 34 }, (_, i) => [`G-${i}`, goal(i, 'verified')])), batches: {}, pregates: {} }));
    nodePlace(d);
    expect(launched).toEqual([['spot', 9], ['big', 18], ['missing', 6]]);
    // Nine goals consume one of the five RAM-backed spot batches.
    expect(hostBatchRoom(d, readLedger(d), 'spot')).toEqual({ cap: 5, placed: 1, left: 4 });
    const broken = { ...d, ports: { ...ports, batchHost: () => { throw new Error('facts offline'); } } };
    expect(hostBatchCapacity(broken, 'broken')).toEqual({ host: 'broken', slots: 6, limitedBy: 'unmeasured', reason: 'facts offline' });
  } finally {
    if (previousLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
    else process.env.RESOURCE_FACTS_LEDGER = previousLedger;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a measured zero-slot host never launches a batch', () => {
  const dir = mkdtempSync(join(tmpdir(), 'room-zero-'));
  try {
    const goal = { id: 'G', version: 'v', kind: 'implement', world: 'ops', priority: 'P0', title: 't', done: 'd', route: 'goal', why: '', status: 'verified', attempts: 0, at: '2026-12-06T00:00:00Z', triedHosts: [], goal: 'test' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { G: goal }, batches: {}, pregates: {} }));
    let count = 0;
    const ports = { hosts: () => ['small'], batchHost: () => ({ ...hosts.small!, load1: 8 }), accountPin: () => ({ account: null, why: '' }), launch: () => { count += 1; return { ok: true, detail: 'ok' }; } } as unknown as ConductorPorts;
    nodePlace({ dir, ports, policy, now: new Date('2026-12-06T12:00:00Z'), runId: 'test' });
    expect(count).toBe(0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('resource facts use available RAM without fabricating total RAM', () => {
  const fact = batchHostFromFact({ host: 'spot', ncpu: 32, load1: 10, memAvailGb: 282 });
  expect(fact).toEqual({ hostname: 'spot', cpus: 32, load1: 10, freeRamMb: 288768, totalRamMb: null });
  const d = { policy, ports: { batchHost: () => fact } } as unknown as ConductorDeps;
  expect(hostBatchCapacity(d, 'spot')).toEqual({ host: 'spot', slots: 18, limitedBy: 'cpu', reason: 'total RAM unavailable; using available RAM' });
  expect(batchHostFromFact({ host: 'missing', ncpu: 8, load1: 7 })).toBeNull();
});

test('guardian total RAM participates in the worker reserve calculation', () => {
  const fact = batchHostFromFact({ host: 'small', ncpu: 8, load1: 0, memAvailGb: 16, guardian: { capacity: { memGb: 16 } } });
  expect(fact?.totalRamMb).toBe(16384);
  const d = { policy, ports: { batchHost: () => fact } } as unknown as ConductorDeps;
  expect(hostBatchCapacity(d, 'small')).toEqual({ host: 'small', slots: 3, limitedBy: 'ram' });
});

test('zero-slot hosts do not suppress a capacity request', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'room-ask-'));
  try {
    const goal = { id: 'G', version: 'v', kind: 'implement', world: 'ops', priority: 'P0', title: 't', done: 'd', route: 'goal', why: '', status: 'verified', attempts: 0, at: '2026-12-06T00:00:00Z', triedHosts: [], goal: 'test' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { G: goal }, batches: {}, pregates: {} }));
    const asks: unknown[] = [];
    const ports = { hosts: () => ['small'], batchHost: () => ({ ...hosts.small!, load1: 8 }), throughput: () => ({ lands: 0, target: 15 }), boards: () => [], capacityAskWrite: (ask: unknown) => { asks.push(ask); return true; } } as unknown as ConductorPorts;
    await nodeRead({ dir, ports, policy, now: new Date('2026-12-06T12:00:00Z'), runId: 'test' });
    const capacity = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')).capacity;
    expect(capacity.freeHosts).toBe(0);
    expect(capacity.hosts[0].slots).toBe(0);
    expect(asks.length).toBe(1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('unknown total RAM still keeps the OS reserve — same slots as the host with its total known', () => {
  const policy = loadFleetBatchPolicy();
  const known = batchSlots({ hostname: 'h', cpus: 64, load1: 0, freeRamMb: 16384, totalRamMb: 16384 }, policy);
  const unknown = batchSlots({ hostname: 'h', cpus: 64, load1: 0, freeRamMb: 16384, totalRamMb: null }, policy);
  expect(unknown.slots).toBe(known.slots);
  expect(unknown.limitedBy).toBe('ram');
});

test('capacity.hosts lists every target host — busy (no batch room left) and held hosts carry why they take no batch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'room-rows-'));
  try {
    // FLEET-HOST-MULTI-BATCH: busy = the host's batch room (min(host_batches_max, ⌊32 ÷ host_cores_per_batch⌋) = 5) is used up
    const full = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`b${i}`, { id: `b${i}`, host: 'big', goals: [], at: '2026-12-06T11:50:00Z', state: 'placed' }]));
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, pregates: {},
      batches: full,
      hostHolds: { gone: { until: '2026-12-06T13:00:00Z', why: 'infra', at: '2026-12-06T11:00:00Z' } } }));
    const ports = { hosts: () => ['big', 'small', 'gone'], batchHost: (h: string) => hosts[h] ?? null, throughput: () => ({ lands: null, target: null }), boards: () => [] } as unknown as ConductorPorts;
    await nodeRead({ dir, ports, policy, now: new Date('2026-12-06T12:00:00Z'), runId: 'test' });
    const capacity = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')).capacity;
    expect(capacity.hosts).toEqual([
      { host: 'big', slots: 18, limitedBy: 'cpu', batches: { cap: 5, placed: 5, left: 0 }, excluded: 'busy' }, { host: 'small', slots: 1, limitedBy: 'cpu', batches: { cap: 1, placed: 0, left: 1 } }, { host: 'gone', slots: 6, limitedBy: 'unmeasured', reason: 'host RAM, CPU or load unavailable', excluded: 'held' },
    ]);
    expect(capacity.room).toBe(1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the capacity ask sizes a host by the measured batches — none above 0 keeps the unmeasured batch size', () => {
  const now = new Date('2026-12-06T12:00:00Z');
  expect(capacityAskOf({ deficit: 10, freeHosts: 0, waiting: 7, hostSlots: [0, 0] }, policy, now)?.extra).toBe(Math.min(policy.capacity.ask.maxExtra, 2));
  expect(capacityAskOf({ deficit: 10, freeHosts: 0, waiting: 7, hostSlots: [] }, policy, now)?.extra).toBe(Math.min(policy.capacity.ask.maxExtra, 2));
  expect(capacityAskOf({ deficit: 10, freeHosts: 0, waiting: 7, hostSlots: [0, 3] }, policy, now)?.extra).toBe(Math.min(policy.capacity.ask.maxExtra, 3));
});
