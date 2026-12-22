// E4 synthetic-universe verification for HOST-LIVENESS-ONE-PROBE (0.4.5 P1):
// (1) Legacy host-ready / convergence / readiness / heartbeat cron & launchd probes = 0 after retirement.
// (2) Synthetic universe injects 2 events each of host-down, host-slow, host-recovery, probe-timeout (+ 2 stopped-vm):
//     -> red fires ONLY on genuine host-down (2/2), false reds = 0, recovery clears red cleanly.
// (3) Declarative `host-liveness-absent` trigger parses, pairs with guardian `supervises:`, and evaluates `absent` predicate.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  auditLegacyHostProbes,
  evaluateWorldSweepLiveness,
  loadHostLivenessPolicy,
  type HostLivenessHistory,
  type LegacyScheduleEntry,
  type WorldSweepHostSample,
} from './index.js';
import { evaluatePredicate, type ConditionProbes } from '../../loops/trigger-conditions.js';
import { readTriggerDecl } from '../../loops/trigger-registry.js';

const REPO = resolve(import.meta.dir, '../../..');
const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('HOST-LIVENESS-ONE-PROBE', () => {
  test('synthetic universe: 2x each of host-down, host-slow, host-recovery, probe-timeout (+ stopped-vm) -> red ONLY on down, 0 false reds', () => {
    const policy = loadHostLivenessPolicy();
    let history: ReadonlyMap<string, HostLivenessHistory> = new Map();

    // Baseline sweep: all active hosts & services healthy, two burst VMs intentionally stopped.
    const t0 = evaluateWorldSweepLiveness([
      { hostId: 'host-alpha', kind: 'host', declaredState: 'live', powerState: 'on', reachable: true, latencyMs: 120, observedAt: '2026-12-02T01:00:00.000Z' },
      { hostId: 'host-beta', kind: 'host', declaredState: 'live', powerState: 'on', reachable: true, latencyMs: 150, observedAt: '2026-12-02T01:00:00.000Z' },
      { hostId: 'host-gamma', kind: 'host', declaredState: 'live', powerState: 'on', reachable: true, latencyMs: 110, observedAt: '2026-12-02T01:00:00.000Z' },
      { hostId: 'svc-api-1', kind: 'service', declaredState: 'live', powerState: 'on', reachable: true, latencyMs: 95, observedAt: '2026-12-02T01:00:00.000Z' },
      { hostId: 'vm-burst-1', kind: 'vm', declaredState: 'off', powerState: 'stopped', reachable: false, observedAt: '2026-12-02T01:00:00.000Z' },
      { hostId: 'vm-burst-2', kind: 'vm', declaredState: 'off', powerState: 'deallocated', reachable: false, observedAt: '2026-12-02T01:00:00.000Z' },
    ], history, '2026-12-02T01:00:00.000Z', policy);
    history = t0.nextHistory;
    expect(t0.redHostIds).toEqual([]);
    expect(t0.stoppedVmIds).toEqual(['vm-burst-1', 'vm-burst-2']);

    // Event batch 1: 2 host-down + 2 host-slow + 2 probe-timeout + 2 stopped-vm
    const incidentSamples: WorldSweepHostSample[] = [
      // 2 genuine host-down events (live hosts unreachable without timeout)
      { hostId: 'host-alpha', kind: 'host', declaredState: 'live', powerState: 'on', reachable: false, error: 'connection-refused', observedAt: '2026-12-02T01:15:00.000Z' },
      { hostId: 'svc-api-1', kind: 'service', declaredState: 'live', powerState: 'on', reachable: false, error: 'service-dead', observedAt: '2026-12-02T01:15:00.000Z' },
      // 2 host-slow events (reachable but >= slowLatencyMs)
      { hostId: 'host-beta', kind: 'host', declaredState: 'live', powerState: 'on', reachable: true, latencyMs: 4200, observedAt: '2026-12-02T01:15:00.000Z' },
      { hostId: 'host-gamma', kind: 'host', declaredState: 'live', powerState: 'on', reachable: true, latencyMs: 5100, observedAt: '2026-12-02T01:15:00.000Z' },
      // 2 probe-timeout events (explicit timedOut or >= probeTimeoutMs)
      { hostId: 'host-delta', kind: 'host', declaredState: 'live', powerState: 'on', reachable: false, timedOut: true, error: 'ssh-timeout', observedAt: '2026-12-02T01:15:00.000Z' },
      { hostId: 'host-epsilon', kind: 'host', declaredState: 'live', powerState: 'on', reachable: false, latencyMs: 26000, error: 'probe-deadline', observedAt: '2026-12-02T01:15:00.000Z' },
      // 2 stopped-vm events (must never be red)
      { hostId: 'vm-burst-1', kind: 'vm', declaredState: 'off', powerState: 'stopped', reachable: false, observedAt: '2026-12-02T01:15:00.000Z' },
      { hostId: 'vm-burst-2', kind: 'vm', declaredState: 'off', powerState: 'deallocated', reachable: false, observedAt: '2026-12-02T01:15:00.000Z' },
    ];
    const t1 = evaluateWorldSweepLiveness(incidentSamples, history, '2026-12-02T01:15:00.000Z', policy);
    history = t1.nextHistory;

    // Red fires ONLY on the 2 genuine host-down events; 0 false reds from slow / timeout / stopped-vm.
    expect(t1.redHostIds).toEqual(['host-alpha', 'svc-api-1']);
    expect(t1.slowHostIds).toEqual(['host-beta', 'host-gamma']);
    expect(t1.timeoutHostIds).toEqual(['host-delta', 'host-epsilon']);
    expect(t1.stoppedVmIds).toEqual(['vm-burst-1', 'vm-burst-2']);
    const nonDownReds = t1.verdicts.filter((v) => v.state !== 'down' && v.red);
    expect(nonDownReds).toEqual([]);

    // Event batch 2: 2 host-recovery events clear red cleanly; slow & timeout also settle with 0 false reds.
    const t2 = evaluateWorldSweepLiveness([
      { hostId: 'host-alpha', kind: 'host', declaredState: 'live', powerState: 'on', reachable: true, latencyMs: 140, observedAt: '2026-12-02T01:30:00.000Z' },
      { hostId: 'svc-api-1', kind: 'service', declaredState: 'live', powerState: 'on', reachable: true, latencyMs: 105, observedAt: '2026-12-02T01:30:00.000Z' },
      { hostId: 'host-beta', kind: 'host', declaredState: 'live', powerState: 'on', reachable: true, latencyMs: 220, observedAt: '2026-12-02T01:30:00.000Z' },
      { hostId: 'host-gamma', kind: 'host', declaredState: 'live', powerState: 'on', reachable: true, latencyMs: 180, observedAt: '2026-12-02T01:30:00.000Z' },
      { hostId: 'host-delta', kind: 'host', declaredState: 'live', powerState: 'on', reachable: true, latencyMs: 310, observedAt: '2026-12-02T01:30:00.000Z' },
      { hostId: 'host-epsilon', kind: 'host', declaredState: 'live', powerState: 'on', reachable: true, latencyMs: 280, observedAt: '2026-12-02T01:30:00.000Z' },
      { hostId: 'vm-burst-1', kind: 'vm', declaredState: 'off', powerState: 'stopped', reachable: false, observedAt: '2026-12-02T01:30:00.000Z' },
      { hostId: 'vm-burst-2', kind: 'vm', declaredState: 'off', powerState: 'deallocated', reachable: false, observedAt: '2026-12-02T01:30:00.000Z' },
    ], history, '2026-12-02T01:30:00.000Z', policy);

    expect(t2.redHostIds).toEqual([]);
    expect(t2.recoveredHostIds).toEqual(['host-alpha', 'svc-api-1']);
    expect(t2.stoppedVmIds).toEqual(['vm-burst-1', 'vm-burst-2']);
  });

  test('legacy 13+3 host-ready / convergence / readiness / heartbeat cron & launchd audit reaches 0 after retirement', () => {
    const policy = loadHostLivenessPolicy();
    const beforeRetire: LegacyScheduleEntry[] = [
      { id: 'cron-host-ready', surface: 'cron', command: 'python3 host-ready.py', active: true },
      { id: 'cron-host-convergence', surface: 'cron', command: 'sh host-convergence.sh', active: true },
      { id: 'launchd-readiness-a194', surface: 'launchd', command: 'python3 readiness-a194.py', active: true },
      { id: 'launchd-heartbeat-watchdog', surface: 'launchd', command: 'sh heartbeat-watchdog.sh', active: true },
      { id: 'cron-trigger-tick', surface: 'cron', command: 'eln loop trigger tick', active: true },
    ];
    const preAudit = auditLegacyHostProbes(beforeRetire, policy);
    expect(preAudit.retiredClean).toBe(false);
    expect(preAudit.activeLegacyCount).toBe(4);
    expect(preAudit.activeLegacyIds).toEqual([
      'cron-host-ready',
      'cron-host-convergence',
      'launchd-readiness-a194',
      'launchd-heartbeat-watchdog',
    ]);

    const afterRetire = beforeRetire.map((entry) => (
      entry.id === 'cron-trigger-tick' ? entry : { ...entry, active: false }
    ));
    const postAudit = auditLegacyHostProbes(afterRetire, policy);
    expect(postAudit.retiredClean).toBe(true);
    expect(postAudit.activeLegacyCount).toBe(0);
    expect(postAudit.activeLegacyIds).toEqual([]);
  });

  test('host-liveness-absent trigger parses, pairs with guardian supervises:, and evaluates absent predicate cleanly', async () => {
    const decl = readTriggerDecl(join(REPO, 'graphs/triggers/host-liveness-absent.yaml'), REPO);
    expect(decl.graphId).toBe('host-liveness-absent');
    expect(decl.condition?.predicate.kind).toBe('absent');

    const guardianYaml = parseYaml(readFileSync(join(REPO, 'graphs/loop-agents/guardian/agent.yaml'), 'utf8')) as {
      supervises?: Array<{ graph?: string }>;
    };
    const supervised = new Set((guardianYaml.supervises ?? []).map((s) => s.graph));
    expect(supervised.has('host-liveness-absent')).toBe(true);
    expect(supervised.has('world-sweep')).toBe(true);

    const nowMs = Date.parse('2026-12-02T02:00:00.000Z');
    const freshMs = Date.parse('2026-12-02T01:50:00.000Z');
    const staleMs = Date.parse('2026-12-02T01:30:00.000Z');

    let mtimeVal: number | null = freshMs;
    let shouldThrow = false;
    const probes: ConditionProbes = {
      now: () => new Date(nowMs),
      watch: async () => null,
      readJson: () => {
        if (shouldThrow) throw new Error('read-timeout');
        if (mtimeVal === null) return undefined;
        const scopes = [{ scope: 'host', ok: true, error: null, seen: 1, appeared: 0, gone: 0, declared: 0 }];
        return { at: new Date(mtimeVal).toISOString(), lines: scopes.length, seeded: 0, scopes };
      },
      mtimeMs: () => mtimeVal,
      readLines: () => [],
      cells: async () => [],
      idleSeats: async () => [],
      landedCount: async () => 0,
      handsUpCount: async () => 0,
      publishedVersions: async () => [],
      installedVersion: async () => null,
      gitRev: async () => null,
    };

    const pred = decl.condition!.predicate;
    const freshEval = await evaluatePredicate(pred, probes, { expand: (s) => s, sinceIso: '2026-12-02T01:00:00.000Z' });
    expect(freshEval.met).toBe(false);

    mtimeVal = staleMs;
    const staleEval = await evaluatePredicate(pred, probes, { expand: (s) => s, sinceIso: '2026-12-02T01:00:00.000Z' });
    expect(staleEval.met).toBe(true);

    // Unreadable source -> unknown (never false absence / false red)
    shouldThrow = true;
    const unknownEval = await evaluatePredicate(pred, probes, { expand: (s) => s, sinceIso: '2026-12-02T01:00:00.000Z' });
    expect(unknownEval.met).toBe(false);
    expect(unknownEval.unknown).toBe(true);
  });

  test('fail-closed policy loader rejects invalid or missing numeric fields', () => {
    const dir = mkdtempSync(join(tmpdir(), 'host-liveness-policy-'));
    tempDirs.push(dir);
    const badPath = join(dir, 'bad-policy.yaml');
    writeFileSync(badPath, 'version: 1\nsweep_fresh_within_min: -5\n', 'utf8');
    expect(() => loadHostLivenessPolicy(badPath)).toThrow('Invalid host-liveness policy field "sweep_fresh_within_min"');
  });
});
