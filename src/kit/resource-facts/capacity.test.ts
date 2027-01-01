import { describe, expect, test } from 'bun:test';
import { capacityRouteOrder, loadCapacityPolicy, localDiskFreeMb, memGb, parseCapacityPolicy, rankHostsByCapacity, rootDiskFreeMb, type CapacityPolicy } from './capacity';
import { hostsFor } from './route';
import type { HostFact, ResourceFacts } from './types';

const NOW = Date.parse('2026-12-04T07:40:00+09:00');
const AT = '2026-12-03T22:35:00Z'; // 5 min before NOW
// 출처: #42633 — the capacity: block of graphs/policies/land-checks-remote.yaml
const POL: CapacityPolicy = { minFreeCores: 4, maxLoadPerCpu: 0.85, maxFactAgeMin: 15, minMemAvailGb: 12 };
const host = (h: string, o: Partial<HostFact> = {}): HostFact => ({
  host: h, roles: ['gate', 'test', 'hand'], paid: false, paidApproved: false, hq: false, health: 'healthy', priority: 50, ncpu: 16, note: null, source: 'policy', ...o,
});
const facts = (hosts: HostFact[]): ResourceFacts => ({ hosts } as unknown as ResourceFacts);

describe('HOST-CAPACITY-ORDER (12-04 07:13 «pregate/preflight host = current load, not list position»)', () => {
  test('the shipped policy carries the free-RAM line', () => {
    // 출처: #42633 — the checked-in policy file
    expect(loadCapacityPolicy()).toEqual({ minFreeCores: 4, maxLoadPerCpu: 0.85, maxFactAgeMin: 20, remeasureAfterMin: 3, minMemAvailGb: 12, localBonusCores: 8, cpuSpanMinSec: 20 });
    expect(parseCapacityPolicy('capacity: { min_free_cores: 1, max_load_per_cpu: 1, max_fact_age_min: 5 }').minMemAvailGb).toBe(0);
    expect(() => parseCapacityPolicy('capacity: { min_free_cores: 1, max_load_per_cpu: 1, max_fact_age_min: 5, min_mem_avail_gb: -1 }')).toThrow('capacity.min_mem_avail_gb');
  });

  test('route order: room first by free cores · unmeasured in priority order · busy last (load, cores or RAM) — never dropped', () => {
    const order = capacityRouteOrder([
      host('first-in-list', { ncpu: 18, load1: 44, loadAt: AT, memAvailGb: 91 }),   // load/cpu 2.4 → busy
      host('low-ram', { ncpu: 32, load1: 2, loadAt: AT, memAvailGb: 8 }),           // RAM 8 < 12 → busy
      host('unmeasured'),
      host('stale', { ncpu: 32, load1: 1, loadAt: '2026-12-03T21:00:00Z' }),          // 100 min old → unmeasured
      host('roomy', { ncpu: 32, load1: 10, loadAt: AT, memAvailGb: 74 }),
      host('small', { ncpu: 14, load1: 4, loadAt: AT, memAvailGb: 34 }),
    ], POL, NOW);
    expect(order).toEqual(['roomy', 'small', 'unmeasured', 'stale', 'low-ram', 'first-in-list']);
  });

  test('hostsFor: heavy purposes in capacity order, light ones in priority order, no policy = priority order', () => {
    const f = facts([
      host('mbp-like', { priority: 1, ncpu: 18, load1: 44, loadAt: AT, memAvailGb: 91 }),
      host('gcp-like', { priority: 59, ncpu: 32, load1: 10, loadAt: AT, memAvailGb: 74 }),
    ]);
    expect(hostsFor('pregate', { facts: f, capacity: POL, nowMs: NOW, probe: host => ({ host, reachable: true, load1: 0, ncpu: 8, diskFreeMb: 1000000 }) })).toEqual(['gcp-like', 'mbp-like']);
    expect(hostsFor('tsc', { facts: f, capacity: POL, nowMs: NOW })).toEqual(['gcp-like', 'mbp-like']);
    expect(hostsFor('hand-placement', { facts: f, capacity: POL, nowMs: NOW })).toEqual(['mbp-like', 'gcp-like']);
    expect(hostsFor('pregate', { facts: f, capacity: null, nowMs: NOW, probe: host => ({ host, reachable: true, load1: 0, ncpu: 8, diskFreeMb: 1000000 }) })).toEqual(['mbp-like', 'gcp-like']);
  });

  test('land ranking skips a host short of RAM and names why', () => {
    const r = rankHostsByCapacity([{ host: 'a', ncpu: 32, load1: 2, loadAt: AT, memAvailGb: 6, health: 'healthy' }, { host: 'b', ncpu: 16, load1: 2, loadAt: AT, health: 'healthy' }], POL, NOW);
    expect(r).toEqual({ ordered: ['b'], skipped: [{ host: 'a', why: 'free RAM 6 GB < 12 GB' }] });
  });

  test('probe free-RAM line: KB → GB · empty or junk = unread', () => {
    expect([memGb('95367431'), memGb(''), memGb(undefined), memGb('n/a'), memGb('0')]).toEqual([91, null, null, null, null]);
  });

  test('work-directory disk is batch capacity and root disk remains a separate reading', () => {
    const free = (path: string) => path.endsWith('/fleet-work') ? 183_000 : 51_000;
    expect(localDiskFreeMb('/synthetic', free)).toBe(183_000);
    expect(rootDiskFreeMb(free)).toBe(51_000);
    expect(rootDiskFreeMb(path => { expect(path).toBe('/'); throw new Error('unreadable'); })).toBeNull();
  });
});

test('this computer\'s free memory is read like a server\'s: a Mac\'s inactive pages count, and a failed reading falls back', async () => {
  const { localMemAvailGb, MEM_AVAIL_KB } = await import('./capacity.js');
  // HQ on 31 December: about 2.6 GB of «free» pages, 55 GB inactive. The shell line answers the sum in KB.
  expect(localMemAvailGb(() => String(Math.round((157851 + 3359818 + 7484) * 16384 / 1024)) + '\n', () => 157851 * 16384)).toBe(54);
  // what the old way said for the same computer
  expect(Math.round(157851 * 16384 / 2 ** 30)).toBe(2);
  // unread, empty or thrown: the old number, never nothing
  expect(localMemAvailGb(() => undefined, () => 8 * 2 ** 30)).toBe(8);
  expect(localMemAvailGb(() => '', () => 8 * 2 ** 30)).toBe(8);
  expect(localMemAvailGb(() => { throw new Error('no shell'); }, () => 8 * 2 ** 30)).toBe(8);
  // the real reading on the computer the test runs on is a number of GB, not less than its «free» pages alone
  const real = localMemAvailGb();
  expect(Number.isFinite(real) && real >= 0).toBe(true);
  expect(MEM_AVAIL_KB).toContain('Pages inactive');
});
