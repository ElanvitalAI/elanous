// GUARDIAN-PULSE-BUDGET sim — 12-06 03:01–04:31Z the guardian pulse was killed at the 600 s node timeout six times in a row (profile:
// 13 retired spot rows × reap ps ⊕ registry ⊕ hand-disk ssh × ConnectTimeout = 345 s · the 24 h exposure scan 61 s · load 88).
// Scenes: one host hung · ssh refused · all hosts slow (load 100+) · no probe at all · the pulse past its budget · the scan cadence.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileMemory } from '../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR, type GuardianPorts, type GuardianView } from './body.js';
import { gp } from './def.js';
import type { HostProbe } from './hosts.js';
import { runResidentPulse, type PulseDeps } from './pulse.js';
import { reachableForSweep } from '../kit/resource-facts/route.js';
import { cachedScan } from '../kit/guard/secret-exposure-scan.js';

const T0 = new Date('2026-12-06T04:20:00.000Z');
const hosts = ['msb1', 'minim5', 'mbp', 'spot-aws-12041758-imux', 'spot-aws-12042228-oyh2'];

describe('per-host sweeps never wait on a host this pulse found unreachable', () => {
  test('one host hung (probe timed out) and one retired spot (tailnet offline) are skipped · the rest are swept', () => {
    const probes: HostProbe[] = [
      { host: 'msb1', reachable: false, load1: null, ncpu: null, why: 'probe timed out' },
      { host: 'minim5', reachable: true, load1: 5, ncpu: 18 }, { host: 'mbp', reachable: true, load1: 15, ncpu: 18 },
      { host: 'spot-aws-12041758-imux', reachable: false, load1: null, ncpu: null, why: 'tailnet offline' },
      { host: 'spot-aws-12042228-oyh2', reachable: false, load1: null, ncpu: null, why: 'tailnet offline' },
    ];
    expect(reachableForSweep(hosts, probes)).toEqual({ hosts: ['minim5', 'mbp'], skipped: ['msb1', 'spot-aws-12041758-imux', 'spot-aws-12042228-oyh2'] });
  });
  test('ssh refused (rc 255) is unreachable → skipped', () => {
    const r = reachableForSweep(['minih', 'minim5'], [{ host: 'minih', reachable: false, load1: null, ncpu: null, why: 'Connection refused' }, { host: 'minim5', reachable: true, load1: 1, ncpu: 18 }] as HostProbe[]);
    expect(r.hosts).toEqual(['minim5']); expect(r.skipped).toEqual(['minih']);
  });
  test('all hosts slow (load 100+) but answering are still swept — busy is not dead', () => {
    const probes = hosts.map((h): HostProbe => ({ host: h, reachable: true, load1: 124, ncpu: 32 }));
    expect(reachableForSweep(hosts, probes)).toEqual({ hosts, skipped: [] });
  });
  test('a host outside the probe set (HQ · local) keeps its turn · no probe at all = sweep everything (the tick door)', () => {
    expect(reachableForSweep(['mshq', 'minim5'], [{ host: 'minim5', reachable: true, load1: 1, ncpu: 18 }] as HostProbe[]).hosts).toEqual(['mshq', 'minim5']);
    expect(reachableForSweep(hosts, null).hosts).toEqual(hosts);
  });
});

function deps(root: string, now: Date, clock: () => number): PulseDeps {
  const memory = fileMemory(root, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
  const probes: HostProbe[] = [{ host: 'msb1', reachable: true, load1: 124, ncpu: 32 }, { host: 'minim5', reachable: true, load1: 2, ncpu: 18 }];
  const view: GuardianView = { now, probes, procs: new Map(), registry: new Map(), ready: { total: 0, p0: 0 }, hands: [] };
  const ports: GuardianPorts = { memory, kill: () => ({ killed: [], skipped: [] }), writeRoute: () => {}, post: () => 1, audit: () => {} };
  return {
    stateRoot: root, now, memory, clock,
    probes: () => probes, fuelSnapshot: () => null, credentials: () => [], scanSecrets: () => [], refreshFuel: () => {},
    supervisors: () => [], post: () => 1, heavy: () => ({ view, ports, close: () => {} }), beat: () => {},
  };
}

describe('the pulse ends inside its budget — late subs are deferred, never lost', () => {
  test('each sub costs 100 s (load 124): subs past pulse_budget_sec are deferred · not marked spawned · due again next pulse', () => {
    const root = mkdtempSync(join(tmpdir(), 'guardian-pulse-budget-'));
    let t = 0; const slow = () => (t += 100_000); // every clock read = 100 s later (a slow sub between two reads)
    const r = runResidentPulse(deps(root, T0, slow));
    expect(r.deferred).toEqual(expect.arrayContaining([expect.any(String)]));
    for (const x of r.deferred ?? []) expect(r.spawned.some(s => s.startsWith(`${x}(`))).toBe(false);
    expect(r.spawned).toEqual(expect.arrayContaining([expect.any(String)]));
    expect(Object.keys(r.subMs ?? {}).length).toBe(r.spawned.length);
    // next pulse (fast clock · 3 min later): the deferred subs run now — their spawn mark was never written
    const r2 = runResidentPulse(deps(root, new Date(T0.getTime() + 3 * 60_000), Date.now));
    for (const x of r.deferred ?? []) expect(r2.spawned.some(s => s.startsWith(`${x}(`))).toBe(true);
    expect(r2.deferred).toBeUndefined();
  });
  test('the budget is a policy number (agent.yaml pulse_budget_sec) under the 600 s node timeout', () => {
    expect(gp('pulse_budget_sec')).toBeGreaterThan(0);
    expect(gp('pulse_budget_sec') + 2 * gp('brain_timeout_sec')).toBeLessThan(600);
  });
});

describe('the exposure scan runs at most every secret_scan_every_min', () => {
  test('inside the window the last result is served without a run · past it the scan runs · a failed run serves the last', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'guardian-scan-')), 'secret-scan.json');
    let runs = 0;
    const scan = (rows: number[] | null) => () => { runs++; return rows; };
    expect(cachedScan(path, 0, 30 * 60_000, scan([1]))).toEqual([1]);
    expect(cachedScan(path, 10 * 60_000, 30 * 60_000, scan([2]))).toEqual([1]);
    expect(runs).toBe(1);
    expect(cachedScan(path, 31 * 60_000, 30 * 60_000, scan(null))).toEqual([1]);
    expect(cachedScan(path, 32 * 60_000, 30 * 60_000, scan([3]))).toEqual([3]);
    expect(runs).toBe(3);
    expect(cachedScan(join(path, 'none', 'x.json'), 0, 1, scan(null))).toEqual([]);
  });
});
