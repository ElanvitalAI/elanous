import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HostProbe } from '../../guardian-agent/hosts.js';
import { hostSeenGeneration } from '../../hq/host-seen.js';
import { recordSlotCapacityPolicy } from '../../resource-ledger/resource-ledger.js';
import {
  hostSpreadPolicyPath,
  isReviewHandPriorityHost,
  liveHostSpreadState,
  parseHostSpreadPolicy,
  pickHostWithSpread,
  readRecentDispatchCounts,
} from './host-spread.js';
import { diskFactYoung, hostsFor, pickHost } from './route.js';
import type { HostFact, ResourceFacts } from './types.js';

const temps: string[] = [];
const mkTemp = (prefix: string): string => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  temps.push(d);
  return d;
};

afterEach(() => {
  while (temps.length) {
    const d = temps.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

function makeFacts(hosts: readonly HostFact[]): ResourceFacts {
  return {
    hosts,
    warmPoolQuotas: {},
    accounts: [],
    accountNames: {},
    review: { primary: 'terra', fallback: 'grok', fallbackAfterFailures: 2, fallbackMaxUsedPercent: 70, forbidden: ['glm'], also: [], fallbackWhenPrimaryUnavailable: true },
    llm: { alarmTo: 'OP', routes: {}, uses: {} },
    caps: { accountCap: 0.95, fuelLow: 0.9, grokWeeklyExhaustedPercent: 70, claudeSwitchPercent: 85, codexDefaultCapPercent: 95 },
    expiries: {},
    retryHosts: [],
    creditAccounts: {},
    resolvedAt: '2026-12-01T11:00:00.000Z',
    sources: ['ledger'],
    warnings: [],
  };
}

function hostFact(host: string, partial: Partial<HostFact> = {}): HostFact {
  return {
    host,
    roles: ['test', 'gate', 'review', 'hand'],
    paid: false,
    paidApproved: false,
    hq: false,
    health: 'healthy',
    priority: 1,
    ncpu: 16,
    note: null,
    source: 'ledger',
    ...partial,
  };
}

describe('FLEET-HOST-HQ-SEEN-GATE', () => {
  test('host observation rejects failed, malformed, empty and unknown responses', () => {
    const ask = (status: number | null, stdout: string) => hostSeenGeneration('synthetic-remote', () => ({ status, stdout, stderr: '' }));
    expect(ask(0, '{"seen":true,"generation":7}')).toBe(7);
    expect(ask(3, '{"seen":false,"generation":null}')).toBeNull();
    expect(ask(null, '{"seen":true,"generation":7}')).toBeNull();
    expect(ask(0, '')).toBeNull();
    expect(ask(0, 'broken')).toBeNull();
    expect(ask(0, '{"seen":true,"generation":"unknown"}')).toBeNull();
    expect(ask(0, '{"seen":true,"generation":0}')).toBeNull();
    expect(ask(0, '{"seen":false,"generation":7}')).toBeNull();
    expect(ask(0, '{"seen":true,"generation":1.5}')).toBeNull();
    expect(hostSeenGeneration('synthetic-remote', () => { throw new Error('unreachable'); })).toBeNull();
  });
  test('ta-launch rejects never and unknown generations while keeping a seen host', () => {
    const facts = makeFacts([hostFact('never'), hostFact('unknown'), hostFact('ready')]);
    const hqSeen = (host: string): number | null => host === 'ready' ? 7 : host === 'unknown' ? 0 : null;
    const rejected: string[] = [];
    expect(hostsFor('ta-launch', { facts, capacity: null, hqSeen, onIneligible: row => rejected.push(`${row.host}:${row.why}`) })).toEqual(['ready']);
    expect(rejected).toEqual(['never:HQ generation unknown or never seen', 'unknown:HQ generation unknown or never seen']);
    const picked = pickHost('ta-launch', { facts, hqSeen, leaseFull: new Set(), recordDispatch: false,
      probe: host => ({ host, reachable: true, load1: 1, ncpu: 16 }) });
    expect(picked.host).toBe('ready');
    expect(picked.candidates).toEqual(['ready']);
    expect(picked.skipped.map(row => row.host)).toEqual(['never', 'unknown']);
  });
});

describe('PREGATE-HOST-SPREAD', () => {
  test('refuses a host when its dispatch decision cannot be recorded', () => {
    const stateRoot = mkTemp('host-pick-record-failure-');
    mkdirSync(join(stateRoot, 'resource-facts', 'host-pick-dispatch.jsonl'), { recursive: true });
    const picked = pickHost('test-run', {
      stateRoot, facts: makeFacts([hostFact('gate-a')]), leaseFull: new Set(), inflight: {}, capacities: {},
      probe: host => ({ host, reachable: true, load1: 1, ncpu: 16 }),
    });
    expect(picked.host).toBeNull();
    expect(picked.why).toContain('record');
  });
  test('pregate skips a host reserved by the disk-pressure hold', () => {
    const facts = makeFacts([hostFact('minih', { health: 'reserved', note: 'disk pressure' }), hostFact('gate-b')]);
    const result = pickHost('pregate', {
      facts, leaseFull: new Set(),
      probe: h => ({ host: h, reachable: true, diskFreeMb: 30000, load1: h === 'minih' ? 0 : 2, ncpu: 16 }),
      recordDispatch: false,
    });
    expect(result.host).toBe('gate-b');
    expect(result.skipped.some(s => s.host === 'minih' && s.why.includes('disk'))).toBe(true);
  });

  test('pregate enforces the disk floor and fails closed on missing measurements', () => {
    const facts = makeFacts([hostFact('low'), hostFact('edge'), hostFact('unknown')]);
    const pick = (purpose: 'pregate' | 'test-run', values: Record<string, number | null>) => pickHost(purpose, {
      facts, leaseFull: new Set(), recordDispatch: false,
      probe: h => ({ host: h, reachable: true, load1: h === 'low' ? 0 : 1, ncpu: 16, diskFreeMb: values[h] }),
    });
    const result = pick('pregate', { low: 20479, edge: 20480, unknown: null });
    expect(result.host).toBe('edge');
    expect(result.skipped.find(s => s.host === 'low')?.why).toContain('disk free');
    expect(result.skipped.find(s => s.host === 'unknown')?.why).toContain('measurement unavailable');
    expect(pick('pregate', { low: 0, edge: NaN, unknown: null }).host).toBeNull();
  });

  test('HQ-TICKS-FIT-THEIR-TIME: a young disk reading is used without ssh, an old one is measured again', () => {
    const nowMs = Date.parse('2026-12-23T01:25:00Z'), at = (min: number) => new Date(nowMs - min * 60_000).toISOString(), asked: string[] = [];
    const facts = makeFacts([hostFact('young', { factsAt: at(3), diskFreeMb: 90_000 }), hostFact('young-full', { factsAt: at(3), diskFreeMb: 9_000 }),
      hostFact('old', { factsAt: at(16), diskFreeMb: 9_000 }), hostFact('ahead', { factsAt: at(-5), diskFreeMb: 90_000 }), hostFact('undated', { diskFreeMb: 90_000 })]);
    const probe = (host: string) => { asked.push(host); return { host, reachable: true, load1: 1, ncpu: 8, diskFreeMb: 90_000 }; };
    expect([hostsFor('pregate', { facts, nowMs, capacity: null, probe }).sort(), asked]).toEqual([['ahead', 'old', 'undated', 'young'], ['old', 'ahead', 'undated']]);
    // 0 always measures, also a reading taken this very moment
    expect([diskFactYoung({ factsAt: at(0) }, 0, nowMs), diskFactYoung({ factsAt: at(0) }, 15, nowMs), diskFactYoung({ factsAt: at(15) }, 15, nowMs)]).toEqual([false, true, false]);
  });

  test('shipped graphs/policies/pregate-host-spread.yaml parses cleanly and rejects invalid numbers', () => {
    const text = readFileSync(hostSpreadPolicyPath(), 'utf8');
    const p = parseHostSpreadPolicy(text);
    expect(p).toEqual({
      jobCpuWeight: 2,
      localHeadroomMax: 0.75,
      hardLoadMax: 1,
      reviewHandGatePenalty: 0.35,
      dispatchWindowSec: 120,
      coresPerSlot: 4,
      diskFactMaxAgeMin: 15,
      minDiskFreeMb: 20480, // 출처: #42844 — disk floor used by the host spread policy.
    });
    expect(() => parseHostSpreadPolicy(text.replace('job_cpu_weight: 2.0', 'job_cpu_weight: -1'))).toThrow('invalid spread.job_cpu_weight');
    expect(() => parseHostSpreadPolicy(text.replace('cores_per_slot: 4', 'cores_per_slot: 0'))).toThrow('invalid spread.cores_per_slot');
  });

  test('done criterion: 10 concurrent pregates spread with max share <= 50%, 0 saturated timeouts, review/hand host protected, 4 cloud VMs join under pressure', () => {
    const stateRoot = mkTemp('pregate-spread-10-');
    // Fleet: 3 dedicated local gate/test hosts + 1 review/hand-first laptop (lowest raw load!) + 4 approved cloud VMs.
    const facts = makeFacts([
      hostFact('gate-a', { roles: ['test', 'gate', 'review', 'hand'], ncpu: 18, priority: 1 }),
      hostFact('review-laptop', { roles: ['gate', 'review', 'hand'], ncpu: 18, priority: 2 }),
      hostFact('gate-b', { roles: ['test', 'gate', 'review', 'hand'], ncpu: 32, priority: 3 }),
      hostFact('gate-c', { roles: ['test', 'gate', 'hand'], ncpu: 14, priority: 4 }),
      hostFact('vm-1', { roles: ['test', 'gate', 'burst'], paid: true, paidApproved: true, ncpu: 8, priority: 10 }),
      hostFact('vm-2', { roles: ['test', 'gate', 'burst'], paid: true, paidApproved: true, ncpu: 8, priority: 11 }),
      hostFact('vm-3', { roles: ['test', 'gate', 'burst'], paid: true, paidApproved: true, ncpu: 8, priority: 12 }),
      hostFact('vm-4', { roles: ['test', 'gate', 'burst'], paid: true, paidApproved: true, ncpu: 8, priority: 13 }),
    ]);

    // Raw OS load1 does NOT move yet during a 10-second burst; review-laptop even starts with the lowest raw load (0.9/18 = 0.05)!
    const baseLoad: Record<string, { load1: number; ncpu: number }> = {
      'review-laptop': { load1: 0.9, ncpu: 18 },
      'gate-a': { load1: 3.6, ncpu: 18 },
      'gate-b': { load1: 6.4, ncpu: 32 },
      'gate-c': { load1: 2.8, ncpu: 14 },
      'vm-1': { load1: 0.4, ncpu: 8 },
      'vm-2': { load1: 0.4, ncpu: 8 },
      'vm-3': { load1: 0.4, ncpu: 8 },
      'vm-4': { load1: 0.4, ncpu: 8 },
    };
    const capacities: Record<string, number> = {
      'gate-a': 3, 'review-laptop': 2, 'gate-b': 4, 'gate-c': 2,
      'vm-1': 2, 'vm-2': 2, 'vm-3': 2, 'vm-4': 2,
    };
    const probe = (h: string): HostProbe => ({ host: h, reachable: true, diskFreeMb: 30000, load1: baseLoad[h]!.load1, ncpu: baseLoad[h]!.ncpu });

    const picks: string[] = [];
    let saturatedPicks = 0;
    let clock = Date.parse('2026-12-01T11:00:00.000Z');
    const burstSize = 10; // 출처: #41518 — done criterion: 10 pregates spread with concentration <= 50% and 0 timeouts.

    for (let i = 0; i < burstSize; i++) {
      clock += 1_000;
      const res = pickHost('pregate', {
        facts,
        probe,
        capacities,
        leaseFull: new Set(),
        stateRoot,
        recordDispatch: true,
        nowMs: clock,
      });
      expect(res.host).not.toBeNull();
      picks.push(res.host!);
      const chosenRank = res.ranked.find(r => r.host === res.host);
      if (chosenRank && chosenRank.ratio >= 1) saturatedPicks++;
    }

    const counts: Record<string, number> = {};
    for (const h of picks) counts[h] = (counts[h] ?? 0) + 1;

    const maxHostCount = Math.max(...Object.values(counts));
    const maxShare = maxHostCount / burstSize;
    expect(maxShare).toBeLessThanOrEqual(0.5); // 출처: #41533 — done criterion: max host share <= 50%.
    expect(saturatedPicks).toBe(0);
    expect(Object.keys(counts).length).toBeGreaterThanOrEqual(4); // 출처: #41533 — spread across >= 4 hosts in fleet.
    // Review/hand-first host is protected from pileup (was 7/7 before this fix).
    expect(counts['review-laptop'] ?? 0).toBeLessThanOrEqual(2); // 출처: #41533 — review/hand-first host receives at most overflow share.
    // Dedicated gate hosts took the initial burst before spilling onto approved cloud VMs.
    expect(['gate-a', 'gate-b', 'gate-c']).toContain(picks[0]!);
    expect(picks.some(h => h.startsWith('vm-'))).toBe(true);
  });

  test('review/hand-first host keeps priority for review purpose and accepts overflow when dedicated gate hosts are busy', () => {
    expect(isReviewHandPriorityHost(['gate', 'review', 'hand'])).toBe(true);
    expect(isReviewHandPriorityHost(['test', 'gate', 'review', 'hand'])).toBe(false);

    const facts = makeFacts([
      hostFact('gate-a', { roles: ['test', 'gate', 'review', 'hand'], ncpu: 16, priority: 1 }),
      hostFact('review-laptop', { roles: ['gate', 'review', 'hand'], ncpu: 16, priority: 2 }),
    ]);

    // For `review`, review-laptop has NO penalty and wins when less loaded.
    const revPick = pickHost('review', {
      facts,
      probe: (h) => ({ host: h, reachable: true, diskFreeMb: 30000, load1: h === 'review-laptop' ? 1.6 : 3.2, ncpu: 16 }),
      leaseFull: new Set(),
    });
    expect(revPick.host).toBe('review-laptop');

    // For `pregate`, when gate-a is idle (0.20) vs review-laptop (0.10 + 0.35 = 0.45), gate-a wins!
    const gatePick = pickHost('pregate', {
      facts,
      probe: (h) => ({ host: h, reachable: true, diskFreeMb: 30000, load1: h === 'review-laptop' ? 1.6 : 3.2, ncpu: 16 }),
      leaseFull: new Set(),
    });
    expect(gatePick.host).toBe('gate-a');

    // Overflow: when gate-a is overloaded (14/16 = 0.875 >= localHeadroomMax), review-laptop (1.6/16 + 0.35 = 0.45) takes it.
    const overflowPick = pickHost('pregate', {
      facts,
      probe: (h) => ({ host: h, reachable: true, diskFreeMb: 30000, load1: h === 'review-laptop' ? 1.6 : 14, ncpu: 16 }),
      leaseFull: new Set(),
    });
    expect(overflowPick.host).toBe('review-laptop');
  });

  test('local-before-paid holds under headroom; approved cloud VMs absorb load before local hosts saturate', () => {
    const policy = parseHostSpreadPolicy(readFileSync(hostSpreadPolicyPath(), 'utf8'));
    const idleLocal = pickHostWithSpread([
      { host: 'local-1', roles: ['test', 'gate'], paid: false, hq: false, reachable: true, reserved: false, load1: 2, ncpu: 16, inflight: 0, capacity: 4, priority: 1 }, // 출처: #41533 — synthetic local host fixture.
      { host: 'vm-1', roles: ['test', 'gate', 'burst'], paid: true, hq: false, reachable: true, reserved: false, load1: 0.2, ncpu: 8, inflight: 0, capacity: 2, priority: 10 }, // 출처: #41533 — synthetic cloud VM fixture.
    ], 'pregate', policy);
    expect(idleLocal.host).toBe('local-1');

    // Once local-1 crosses local_headroom_max (3/4 slots = 0.75), idle approved cloud VM wins!
    const busyLocal = pickHostWithSpread([
      { host: 'local-1', roles: ['test', 'gate'], paid: false, hq: false, reachable: true, reserved: false, load1: 2, ncpu: 16, inflight: 3, capacity: 4, priority: 1 }, // 출처: #41533 — synthetic saturated local host fixture.
      { host: 'vm-1', roles: ['test', 'gate', 'burst'], paid: true, hq: false, reachable: true, reserved: false, load1: 0.2, ncpu: 8, inflight: 0, capacity: 2, priority: 10 }, // 출처: #41533 — synthetic idle cloud VM fixture.
    ], 'pregate', policy);
    expect(busyLocal.host).toBe('vm-1');
  });

  test('dispatch ledger expires after dispatch_window_sec and liveHostSpreadState reads RES slot capacities', () => {
    const stateRoot = mkTemp('pregate-ledger-');
    const ledgerPath = join(stateRoot, 'events.jsonl');
    const t0 = Date.parse('2026-12-01T11:00:00.000Z');

    recordSlotCapacityPolicy({ kind: 'host', host: 'gate-a', capacity: 3 }, new Date(t0), ledgerPath); // 출처: #41533 — synthetic RES host capacity row.
    recordSlotCapacityPolicy({ kind: 'host', host: 'gate-b', capacity: 5 }, new Date(t0), ledgerPath); // 출처: #41533 — synthetic RES host capacity row.

    const facts = makeFacts([
      hostFact('gate-a', { ncpu: 16, priority: 1 }),
      hostFact('gate-b', { ncpu: 32, priority: 2 }),
    ]);

    const p1 = pickHost('pregate', {
      facts,
      probe: (h) => ({ host: h, reachable: true, diskFreeMb: 30000, load1: 1, ncpu: h === 'gate-b' ? 32 : 16 }),
      leaseFull: new Set(),
      stateRoot,
      recordDispatch: true,
      nowMs: t0,
    });
    expect(p1.host).toBe('gate-b');
    expect(readRecentDispatchCounts({ stateRoot, windowSec: 120, nowMs: t0 + 10_000 })).toEqual({ 'gate-b': 1 });
    // Expired after 121s.
    expect(readRecentDispatchCounts({ stateRoot, windowSec: 120, nowMs: t0 + 121_000 })).toEqual({});

    const state = liveHostSpreadState({ stateRoot, ledgerPath, windowSec: 120, nowMs: t0 + 10_000 });
    expect(state.capacities).toEqual({ 'gate-a': 3, 'gate-b': 5 });
    expect(state.inflight['gate-b']).toBe(1);
  });
});
