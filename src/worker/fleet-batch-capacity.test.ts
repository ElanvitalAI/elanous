// CHILD-HARNESS-PARALLEL-BATCH — unit tests. Expected values are independent literals (rule 11), not product constants.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { host, POLICY } from './fixtures/fleet-batch-policy.js';
import { batchSlots, parseFleetBatchPolicy } from './fleet-batch.js';
import { probeBatchPolicy } from './fleet-batch-capacity.js';

test('the repo policy file carries the batch block with the measured numbers', () => {
  const { policy, errors } = parseFleetBatchPolicy(readFileSync(join(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'), 'utf8'));
  expect(errors).toEqual([]);
  // 출처: 내부 문서 `WORKER-UNIFY` §19-1 (child harness 450MB measured 12-02) · test peak / reserve ported from #42118
  expect(policy).toMatchObject({ capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, gateReserve: { minCpus: 16, cpus: 4 }, refuseLocalOnHq: true });
});

test('server body room and task limits are parsed and invalid values rejected', () => {
  const text = readFileSync(join(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'), 'utf8');
  expect(parseFleetBatchPolicy(text).policy).toMatchObject({ bodyServerRoomMb: 8192, bodyServerTasksMax: 8192 });
  expect(parseFleetBatchPolicy(text.replace('body_server_tasks_max: 8192', 'body_server_tasks_max: 0')).errors)
    .toContain('batch.body_server_tasks_max: a positive integer is required');
  expect(parseFleetBatchPolicy(text.replace('body_server_room_mb: 8192', 'body_server_room_mb: -1')).errors)
    .toContain('batch.body_server_room_mb: a positive integer is required');
});

test('uncapped policy parses without max_parallel and slots are min(ram, cpu, llm)', () => {
  const text = readFileSync(join(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'), 'utf8');
  expect(text).not.toMatch(/^\s+max_parallel:/m);
  const { policy, errors } = parseFleetBatchPolicy(text);
  expect(errors).toEqual([]);
  expect(policy).not.toHaveProperty('maxParallel');
  expect(batchSlots(host(128, { cpus: 32, load1: 10 }), policy!)).toMatchObject({ slots: 18, limitedBy: 'cpu' });
  expect(batchSlots(host(128, { cpus: 32, load1: 10 }), policy!, 11)).toMatchObject({ slots: 11, limitedBy: 'llm' });
  expect(batchSlots(host(16, { cpus: 32, load1: 10 }), policy!, 11)).toMatchObject({ slots: 3, limitedBy: 'ram' });
});

test('legacy max_parallel is rejected with migration guidance', () => {
  const text = readFileSync(join(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'), 'utf8');
  const result = parseFleetBatchPolicy(text.replace(/^batch:/m, 'batch:\n  max_parallel: 8'));
  expect(result.policy).toBeNull();
  expect(result.errors).toContain('batch.max_parallel: unsupported; remove this setting and use RAM, CPU and LLM capacity');
});

test('a policy without the batch block is refused with the missing key named', () => {
  expect(parseFleetBatchPolicy('version: 1\n').errors).toEqual(['batch: a mapping is required', 'batch.capsule_rss_mb: a positive integer is required',
    'batch.test_peak_mb: a number ≥ 0 is required', 'batch.os_reserve_mb: a number ≥ 0 is required', 'batch.cpu_per_capsule: a number > 0 is required',
    'batch.poll_ms: a positive integer is required', 'batch.goal_timeout_min: a positive integer is required',
    'batch.refuse_local_on_hq: true or false is required']);
});

test('RAM slots: 16 GiB → 3 · 32 GiB → 8 · low available RAM and a busy CPU narrow it', () => {
  expect(batchSlots(host(16), POLICY)).toMatchObject({ slots: 3, ramSlots: 3, limitedBy: 'ram', perCapsuleMb: 3550 });
  expect(batchSlots(host(32), POLICY)).toMatchObject({ slots: 8, ramSlots: 8 });
  expect(batchSlots(host(64), POLICY)).toMatchObject({ slots: 16, ramSlots: 17, limitedBy: 'cpu' });
  expect(batchSlots(host(32, { freeRamMb: 7200 }), POLICY)).toMatchObject({ slots: 2, limitedBy: 'ram' });
  expect(batchSlots(host(32, { cpus: 8, load1: 6.5 }), POLICY)).toMatchObject({ slots: 1, cpuSlots: 1, limitedBy: 'cpu' });
  expect(batchSlots(host(32), POLICY, 2)).toMatchObject({ slots: 2, llmSlots: 2, limitedBy: 'llm' });
  expect(batchSlots(host(4), POLICY)).toMatchObject({ slots: 0, ramSlots: 0 });
});

test('FLEET-GATE-RESERVE: a gate-class host keeps 4 cores for gates — 32 cores at load 20 → 8 · at load 28 → 0 · an 8-core machine keeps all', () => {
  // the shipped reserve (worker-fleet.yaml batch.gate_reserve) — not a literal here
  const p = { ...POLICY, gateReserve: parseFleetBatchPolicy(readFileSync(join(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'), 'utf8')).policy!.gateReserve };
  expect(batchSlots(host(64, { cpus: 32, load1: 20 }), p)).toMatchObject({ cpuSlots: 8 });
  expect(batchSlots(host(64, { cpus: 32, load1: 28 }), p)).toMatchObject({ slots: 0, cpuSlots: 0, limitedBy: 'cpu' });
  expect(batchSlots(host(64, { cpus: 32, load1: 28 }), POLICY)).toMatchObject({ cpuSlots: 4 });
  expect(batchSlots(host(32, { cpus: 8, load1: 2 }), p)).toMatchObject({ cpuSlots: 6 });
  expect(parseFleetBatchPolicy(readFileSync(join(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'), 'utf8').replace('gate_reserve: { min_cpus: 16, cpus: 4 }', 'gate_reserve: { min_cpus: 16, cpus: -1 }')).errors).toEqual(['batch.gate_reserve.cpus: a number ≥ 0 is required']);
});

test('ELAN-LIGHT-BODY-SLOTS: a document Elan on a loaded HQ (load 88 on 18 cores) still gets slots — RAM and LLM gate it, the load does not', () => {
  // the shipped light block (worker-fleet.yaml batch.light_bodies) — not a literal here
  const shipped = parseFleetBatchPolicy(readFileSync(join(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'), 'utf8')).policy!;
  expect(shipped.lightBodies?.kinds).toEqual(['document', 'data', 'media']);
  const hq = host(64, { cpus: 18, load1: 88 }); // 출처: 12-06 17:16 mshq uptime (load 88.53 · 18 cores) — the lecture-prep refusal
  expect(batchSlots(hq, shipped)).toMatchObject({ slots: 0, limitedBy: 'cpu' });           // a code capsule: refused as before
  expect(batchSlots(hq, shipped, null, 'code')).toMatchObject({ slots: 0, limitedBy: 'cpu' });
  expect(batchSlots(hq, shipped, null, 'document')).toMatchObject({ slots: 136, limitedBy: 'ram', perCapsuleMb: shipped.lightBodies!.capsuleRssMb });
  expect(batchSlots(host(64, { cpus: 18, load1: 88, freeRamMb: 900 }), shipped, null, 'data')).toMatchObject({ slots: 2, limitedBy: 'ram' });
  expect(batchSlots(hq, POLICY, null, 'document')).toMatchObject({ slots: 0, limitedBy: 'cpu' }); // no light block = every body is a capsule
  expect(parseFleetBatchPolicy(readFileSync(join(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'), 'utf8').replace('light_bodies: { kinds: [document, data, media], capsule_rss_mb: 450 }', 'light_bodies: { kinds: [], capsule_rss_mb: 0 }')).errors)
    .toEqual(['batch.light_bodies.kinds: a non-empty list of deliverable kinds is required', 'batch.light_bodies.capsule_rss_mb: a positive integer is required']);
});

test('light data fallback keeps available RAM when total RAM already accounts for the OS reserve', () => {
  const shipped = parseFleetBatchPolicy(readFileSync(join(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'), 'utf8')).policy!;
  const busy = host(64, { cpus: 18, load1: 88, freeRamMb: 900 });
  expect(batchSlots(busy, shipped, null, 'data')).toMatchObject({ usableRamMb: 900, ramSlots: 2, slots: 2, limitedBy: 'ram' });
  // With no total measurement the reserve must still be withheld from available RAM.
  expect(batchSlots({ ...busy, totalRamMb: null }, shipped, null, 'data')).toMatchObject({ usableRamMb: 0, ramSlots: 0, slots: 0 });
  // A known total below the reserve must not manufacture room either.
  expect(batchSlots({ ...busy, totalRamMb: shipped.osReserveMb - 1 }, shipped, null, 'data')).toMatchObject({ usableRamMb: 0, slots: 0 });
});

test('RAIL-CANARY-SHORT: one probe goal is not held by the load, RAM still holds it, and two goals are ordinary work', () => {
  const busy = host(64, { cpus: 18, load1: 54 }); // 12-23 10:56 minim5, the canary waiting for idle cores
  expect(batchSlots(busy, probeBatchPolicy(POLICY, [{ probe: true }]))).toMatchObject({ slots: 17, limitedBy: 'ram' });
  expect(batchSlots({ ...busy, freeRamMb: 900 }, probeBatchPolicy(POLICY, [{ probe: true }]))).toMatchObject({ slots: 0, limitedBy: 'ram' });
  for (const goals of [[{}], [{ probe: true }, { probe: true }]])
    expect(batchSlots(busy, probeBatchPolicy(POLICY, goals))).toMatchObject({ slots: 0, limitedBy: 'cpu' });
});
