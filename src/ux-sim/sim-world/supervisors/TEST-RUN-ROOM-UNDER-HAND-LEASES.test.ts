import { afterEach, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import * as ops from '../../../kit/ops-values/reader.js';
import { hostRoom } from '../../../kit/stage-slots/remote-lane.js';
import { reserveScene } from './TEST-RUN-ROOM-UNDER-HAND-LEASES.js';
import { decideCapacity, parseCapacityPolicy, planScale } from '../../../kit/gate-desk/capacity.js';
import { deskCapacityLine, liveScaleTick } from '../../../kit/gate-desk/live.js';
import { liveLaneHosts } from '../../../kit/stage-slots/live.js';
import { hostBatchCapacity, loadFleetConductorPolicy, type ConductorDeps } from '../../../kit/fleet-conductor/graph-nodes.js';
import { reservedTestSlots, testReserveShare } from '../../../kit/stage-slots/test-reserve.js';
import { recordSlotCapacityPolicy, requestSlotLease } from '../../../resource-ledger/resource-ledger.js';
import * as facts from '../../../kit/resource-facts/index.js';

const dirs: string[] = [];
const temp = () => { const d = mkdtempSync(join(tmpdir(), 'test-reserve-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('C1/U1: 16 fully hand-leased idle spots launch 32 of 500 facts in one pass; next pass cannot double count', () => {
  const s = reserveScene(temp());
  expect(s.first.launched).toHaveLength(32);
  expect(new Set(s.first.launched.map(j => j.host)).size).toBe(16);
  expect(s.second.launched).toHaveLength(0);
});
test('E1 mutation: no reserve turns the same launch oracle RED', () => {
  const s = reserveScene(temp(), 0);
  expect(s.first.launched).toHaveLength(0);
  expect(() => expect(s.first.launched).toHaveLength(32)).toThrow();
  expect(Object.values(s.skipped)).toEqual(Array(16).fill('lease-held'));
});
test('E2: overload wins over reserve; stale facts never unlock held leases', () => {
  const overloaded = reserveScene(temp(), testReserveShare(), 9);
  expect(overloaded.first.launched).toHaveLength(0);
  expect(Object.values(overloaded.skipped)).toEqual(Array(16).fill('overloaded'));
  const stale = reserveScene(temp(), testReserveShare(), NaN);
  expect(stale.first.launched).toHaveLength(0);
  expect(Object.values(stale.skipped)).toEqual(Array(16).fill('stale facts'));
});
test('E3: release returns normal measured pool, reserve is not added to it', () => {
  const s = reserveScene(temp(), testReserveShare(), 0.15, true);
  expect(s.room.map(h => h.free)).toEqual(Array(16).fill(6));
  expect(s.second.launched).toHaveLength(0);
});
test('C1: RES hand admission protects the test share; non-test hosts have no reserve', () => {
  const path = join(temp(), 'ledger.jsonl');
  const now = new Date();
  const oldLedger = process.env.RESOURCE_FACTS_LEDGER;
  process.env.RESOURCE_FACTS_LEDGER = path;
  const host = 'worker';
  const mock = spyOn(facts, 'resourceFacts').mockReturnValue({ hosts: [{ host, roles: ['hand', 'test'] }] } as unknown as ReturnType<typeof facts.resourceFacts>);
  try {
    recordSlotCapacityPolicy({ kind: 'host', host, capacity: 8 }, now, path); // 출처: 내부 문서 `GOAL-TEST-RUN-ROOM-UNDER-HAND-LEASES` — eight-slot incident fixture
    const statuses = Array.from({ length: 8 }, (_, n) => requestSlotLease({ requestId: `hand-${n}`, runId: `run-${n}`,
      kind: 'host', host, consumer: 'fleet', purpose: 'hand-placement', ttlMs: 60_000,
      env: { imageFresh: true, namespace: 'sim', providersAvailable: 1 } }, { path, now, policy: { capacity: 8, writtenBy: 'RES' } }).status);
    expect(statuses).toEqual([...Array(6).fill('granted'), 'queued', 'queued']);
    expect(reservedTestSlots(['hand'], 8, testReserveShare())).toBe(0);
    expect(liveLaneHosts('test-run', +now)[0]).toMatchObject({ capacity: 8, active: 6, handActive: 6, testReserve: 2 });
    const d = { dir: temp(), now, policy: loadFleetConductorPolicy(), ports: { testReservedSlots: () => 2 } } as unknown as ConductorDeps;
    const withReserve = hostBatchCapacity(d, host).slots;
    const withoutReserve = hostBatchCapacity({ ...d, ports: { ...d.ports, testReservedSlots: () => 0 } }, host).slots;
    expect(withoutReserve - withReserve).toBe(2);
  } finally { mock.mockRestore(); if (oldLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = oldLedger; }
});
test('C2/C3: real scale tick requests reallocate; guardian refuses lease-held without buying; capacity names causes', () => {
  const root = temp();
  const s = reserveScene(join(root, 'gate-desk'), 0);
  const roomZero = { 'lease-held': 16, overloaded: 0, 'stale facts': 0 };
  const boundary = { room: () => [], laneCap: () => null, roomZero: (lane: string) => lane === 'test-run' ? roomZero : {} };
  liveScaleTick(root, { nowMs: s.now }, boundary);
  const tick = liveScaleTick(root, { nowMs: s.now + 3 * 60_000 }, boundary);
  expect(tick.requested.find(r => r.lane === 'test-run')?.kind).toBe('reallocate');
  expect(deskCapacityLine(tick, s.now)).toContain('lease-held=16,overloaded=0,stale facts=0');
  const policy = parseCapacityPolicy(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
  const plan = planScale({ jobs: s.jobs, kinds: s.kinds, policy, room: {}, roomZero: { 'test-run': roomZero }, rows: [],
    state: { lanes: { 'test-run': { overSince: s.now - 60 * 60_000, emptySince: null } } }, nowMs: s.now });
  expect(plan.requests[0]?.kind).toBe('reallocate');
  const result = decideCapacity({ policy, rows: plan.requests, nowMs: s.now, leases: [], failures: [], candidates: [],
    spend: { estKrw: 0, capKrw: 1, usdKrw: 1 }, planCapSlots: 100 }, {
    requestLease: () => { throw new Error('must not buy a host'); }, releaseLease: () => {}, card: () => 'card',
  });
  expect(result.responses[0]).toMatchObject({ decision: 'refused', refusalClass: 'lease-held', costEstKrw: 0 });
});

test('policy clamps on read; reserve never steals non-hand leases', () => {
  const mock = spyOn(ops, 'withOpsValues').mockReturnValue({ test_run: { reserved_share: 9 } });
  try { expect(testReserveShare()).toBe(0.5); } finally { mock.mockRestore(); }
  expect(hostRoom({ host: 'worker', ok: true, why: 'ready', capacity: 8, active: 8, handActive: 0, testReserve: 2, ncpu: 8, load1: 0.15 },
    { slotsPerHost: null, headroom: 0.75, roomBasis: 'capacity', overloadLine: 1, testReserve: true })).toBe(0);
});
test('registered SimKit proof runs through both engines', async () => {
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const result = await runSimWorldPackInProcess({ world: 'supervisors', packRoot,
    only: 'GOAL-TEST-RUN-ROOM-UNDER-HAND-LEASES-PROOF', seed: 1, engine: 'both',
    expectFile: join(packRoot, 'expect/supervisors/TEST-RUN-ROOM-UNDER-HAND-LEASES.json'), expectBaseFile: null, runDir: temp() });
  expect(result.rows.map(r => r.actual)).toEqual(['pass', 'pass']);
});
