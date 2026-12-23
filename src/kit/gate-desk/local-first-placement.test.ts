// LOCAL-FIRST-PLACEMENT (대표 12-21 15:4x «로컬 > 스팟 > 고정»): 12-21 15:5x the fleet put 6 of 10 batches on fixed r7i VMs while
// msb1 (32 cores) took none — the fleet-goal sort sent every gate-role host last. Proof: local first, then spot, then fixed;
// a gate host keeps gate_reserve_cores free; the pregate route order gives a local host local_bonus_cores.
import { expect, test } from 'bun:test';
import { healMeasurements } from '../host-readiness/capability.js';
import { gatePlacement } from './placement.js';
import { capacityRouteOrder, type CapacityPolicy } from '../resource-facts/capacity.js';
import { hostCostClass } from '../resource-facts/cost-class.js';

const now = Date.now();
const at = new Date(now).toISOString();
const readiness = { verdict: 'ready' as const, at, failed: [], repoLagH: 0,
  passed: ['base', 'work_tree', 'git_identity', 'impl_role', 'worker_identity', 'data_disk', 'repo_fresh', 'relay_status', 'pty_spawn'] };
const fact = (host: string, o: { roles?: string[]; paid?: boolean; preemptible?: boolean; ncpu?: number; load1?: number }) => ({
  host, roles: o.roles ?? ['hand'], paid: o.paid ?? false, paidApproved: o.paid ?? false, ...(o.preemptible ? { preemptible: true } : {}),
  hq: false, health: 'healthy', priority: 0, ncpu: o.ncpu ?? 32, loadAt: at, load1: o.load1 ?? 0, memAvailGb: 256,
  diskFreeMb: 65536, note: null, source: 'ledger', readiness, capability: healMeasurements(readiness, null),
});
const order = (facts: ReturnType<typeof fact>[]) => gatePlacement(now, { event() {} }, undefined, { slots: null, facts: facts as never })(
  { purpose: 'ta-launch', kind: 'fleet-batch', action: 'fleet-goal', candidates: facts.map(f => ({ host: f.host })) });

test('hostCostClass: local 0 · spot 1 · fixed 2', () => {
  expect([hostCostClass({}), hostCostClass({ paid: true, preemptible: true }), hostCostClass({ paid: true })]).toEqual([0, 1, 2]);
});

test('fleet goals fill local before spot before fixed, gate-role local hosts included', () => {
  const got = order([
    fact('fixed-r7i', { paid: true }), fact('spot-1', { paid: true, preemptible: true }),
    fact('msb1', { roles: ['gate', 'hand'], load1: 16 }), fact('minih', { roles: ['gate', 'hand'], ncpu: 14, load1: 6 }),
  ]);
  expect(got.slice(0, 2).sort()).toEqual(['minih', 'msb1']);
  expect(got.slice(2)).toEqual(['spot-1', 'fixed-r7i']);
});

test('a gate-role host short of gate_reserve_cores free cores takes no fleet batch (not busy by the capacity line)', () => {
  const rows: Array<Record<string, unknown>> = [];
  const facts = [fact('gate-host', { roles: ['gate', 'hand'], ncpu: 32, load1: 26 }), fact('hand-host', { ncpu: 32, load1: 26 }), fact('fixed', { paid: true })];
  const got = gatePlacement(now, { event(r) { rows.push(r); } }, undefined, { slots: null, facts: facts as never })(
    { purpose: 'ta-launch', kind: 'fleet-batch', action: 'fleet-goal', candidates: facts.map(f => ({ host: f.host })) });
  expect(got).toEqual(['hand-host', 'fixed']);   // 6 free < shipped gate_reserve_cores 8 · a hand-only host with the same load still takes work
  expect((rows[0]!.skipped as Record<string, string>)['gate-host']).toBe('gate cores reserved');
});

test('a spot rented to implement keeps no cores for gates; a full one and a local gate host still take no fleet batch', () => {
  const both = ['gate', 'hand'], spot = { roles: both, paid: true, preemptible: true, ncpu: 8 };
  expect(order([fact('busy-spot', { ...spot, load1: 3 }), fact('full-spot', { ...spot, load1: 16 }), fact('local-gate', { roles: both, ncpu: 8, load1: 3 })])).toEqual(['busy-spot']);
});

test('pregate route order: a local host ranks with local_bonus_cores more free cores', () => {
  const pol: CapacityPolicy = { minFreeCores: 1, maxLoadPerCpu: 0.95, maxFactAgeMin: 15, localBonusCores: 8 };
  const hosts = [
    { host: 'aws7', ncpu: 16, load1: 4, loadAt: at, paid: true },    // 12 free
    { host: 'msb1', ncpu: 32, load1: 26, loadAt: at },               // 6 free + 8 = 14
  ];
  expect(capacityRouteOrder(hosts, pol, now)).toEqual(['msb1', 'aws7']);
  expect(capacityRouteOrder(hosts, { ...pol, localBonusCores: 0 }, now)).toEqual(['aws7', 'msb1']);
});
