import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readResourceLedger, recordResDecision } from '../resource-ledger/resource-ledger.js';
import type { ProcRow } from '../tui/restart-chain.js';
import { EMPTY_PATROL_STATE, evaluatePatrol, findOrphanTestHolders, type PatrolHost, type PatrolSeat, type PatrolSnapshot } from './patrol.js';
import { patrolStatePath, pressureGuardPath, runResPatrolWith, type PatrolRunDeps, type PressureGuardState } from './patrol-run.js';
import { DEFAULT_RES_POLICY, resolveResPolicy } from './policy.js';

const at = (min: number) => new Date(Date.UTC(2026, 11, 13, 7, min, 0));
const emptySnapshot: PatrolSnapshot = { hosts: [], chains: [], pregateInflight: {}, vms: [], vmSpentTodayUsd: 0 };

function makeProbeHolder(pid: number, opts: { ppid?: number; stateRoot?: string; elapsedSec?: number; command?: string } = {}): ProcRow {
  const stateRoot = opts.stateRoot ?? `/tmp/els-probe-${pid}`;
  return {
    pid,
    ppid: opts.ppid ?? 1,
    pgid: pid,
    stat: 'S',
    tty: '?',
    rssKb: 45_000,
    elapsedSec: opts.elapsedSec ?? 3_600,
    command: opts.command ?? `bun /repo/src/els/holder-main.ts --state-root ${stateRoot} --pane p-${pid} --cwd /tmp --title probe -- sleep 60`,
  };
}

describe('HQ-MEMORY-PRESSURE-GUARD', () => {
  test('C1/E1: swap >= 80% raises warn and >= 90% raises critical even when macOS free% is 87%', () => {
    const policy = resolveResPolicy(undefined);
    expect(policy.load.swapWarnUsedPercent).toBe(80);
    expect(policy.load.swapCriticalUsedPercent).toBe(90);

    const host85: PatrolHost = { host: 'synthetic-mac', at: at(0).toISOString(), memoryAvailablePercent: 87, swapUsedMb: 12_186, swapTotalMb: 14_336 };
    const r85 = evaluatePatrol({ ...emptySnapshot, hosts: [host85] }, policy, EMPTY_PATROL_STATE, at(0));
    expect(r85.findings.map((f) => [f.rule, f.severity])).toEqual([['memory-warn', 'warn']]);
    expect(r85.pressureReclaim?.triggeredBy).toBe('warn');

    const host94: PatrolHost = { host: 'synthetic-mac', at: at(5).toISOString(), memoryAvailablePercent: 87, swapUsedMb: 13_400, swapTotalMb: 14_336 };
    const r94 = evaluatePatrol({ ...emptySnapshot, hosts: [host94] }, policy, EMPTY_PATROL_STATE, at(5));
    expect(r94.findings.map((f) => [f.rule, f.severity])).toEqual([['memory-low', 'critical']]);
    expect(r94.pressureReclaim?.triggeredBy).toBe('critical');

    // Policy overrides control the thresholds (no literals).
    const relaxed = resolveResPolicy({ policy: { load: { swapWarnUsedPercent: 95, swapCriticalUsedPercent: 98 } } } as never);
    expect(evaluatePatrol({ ...emptySnapshot, hosts: [host94] }, relaxed, EMPTY_PATROL_STATE, at(5)).findings).toEqual([]);
  });

  test('U1/Stop: finds exact PIDs of orphan tmp probe holders and never touches nexus, land-train-serve, young, or live-parent holders', () => {
    const probes = Array.from({ length: 74 }, (_, i) => makeProbeHolder(20_000 + i));
    const young = makeProbeHolder(30_001, { elapsedSec: 120 });
    const liveParent = makeProbeHolder(30_002, { ppid: 555 });
    const realSeat = makeProbeHolder(30_003, { stateRoot: '/Users/op/elanous-hq/state' });
    const nexus: ProcRow = { pid: 30_004, ppid: 1, pgid: 30_004, stat: 'S', tty: '?', rssKb: 200_000, elapsedSec: 86_400, command: 'bun /repo/src/nexus/server.ts --state-root /tmp/nexus-test' };
    const landTrain: ProcRow = { pid: 30_005, ppid: 1, pgid: 30_005, stat: 'S', tty: '?', rssKb: 200_000, elapsedSec: 86_400, command: 'bun /repo/src/land-train-serve/main.ts --state-root /tmp/lt-test' };

    const found = findOrphanTestHolders([...probes, young, liveParent, realSeat, nexus, landTrain], DEFAULT_RES_POLICY.load.orphanProbeHolderMinAgeMinutes * 60);
    expect(found.length).toBe(74);
    expect(found.map((h) => h.pid)).toEqual(probes.map((p) => p.pid));
  });

  test('C2/E2/U1: live patrol with 94% swap + 87% free + 74 probe holders + 4d+ working TUI seat reclaims, migrates via update-seat, caps heavy ticks to 1, and records every action in the ledger', async () => {
    const root = mkdtempSync(join(tmpdir(), 'res-mem-guard-'));
    try {
      const ledgerPath = join(root, 'resource-ledger', 'events.jsonl');
      const statePath = patrolStatePath(root);
      const probes = Array.from({ length: 74 }, (_, i) => makeProbeHolder(40_000 + i));
      const killed: Array<{ pid: number; signal: NodeJS.Signals }> = [];
      const migrated: PatrolSeat[] = [];
      const cards: Array<{ to: string; body: string }> = [];
      const workingSeat: PatrolSeat = { id: 'tui:401', seat: 'HAND-04', ageMs: 4 * 86_400_000 + 60_000, working: true };
      const freshSeat: PatrolSeat = { id: 'tui:402', seat: 'HAND-05', ageMs: 2 * 86_400_000, working: false };

      const deps: PatrolRunDeps = {
        now: () => at(0),
        config: () => ({ mode: 'live' }),
        ledger: () => readResourceLedger(ledgerPath),
        processTable: () => probes,
        localMemory: () => ({ memoryAvailablePercent: 87, swapUsedMb: 13_400, swapTotalMb: 14_336, memoryPressureLevel: 'normal' }),
        localHost: () => 'synthetic-host',
        inflightDir: () => join(root, 'inflight'),
        alive: () => false,
        cloud: async () => [],
        credentials: async () => [],
        statePath: () => statePath,
        applyReap: async () => ({ ok: true, detail: 'none' }),
        runVmCommand: () => ({ status: 0, output: '' }),
        recordDecision: (row, now) => recordResDecision(row, now, ledgerPath),
        postCard: (card) => cards.push(card),
        longLivedSeats: (minAgeMs) => [workingSeat, freshSeat].filter((s) => s.ageMs >= minAgeMs),
        killPid: (pid, signal) => { killed.push({ pid, signal }); return { ok: true, detail: `killed ${pid}` }; },
        migrateSeat: async (seat) => { migrated.push(seat); return { ok: true, detail: 'migrated at turn boundary' }; },
      };

      const res = await runResPatrolWith(deps);
      expect(res.mode).toBe('live');
      expect(res.outcome).toBe('ok');
      expect(res.findings.some((f) => (f.rule === 'memory-low' || f.rule === 'memory-warn') && (f.severity === 'warn' || f.severity === 'critical'))).toBe(true);
      expect(cards.length).toBe(1);
      expect(cards[0]!.body).toContain('93%');

      // Exact 74 orphan probe holder PIDs killed; working TUI seat never signalled, only update-seat at turn boundary.
      expect(killed.length).toBe(74);
      expect(killed.map((k) => k.pid)).toEqual(probes.map((p) => p.pid));
      expect(migrated).toEqual([workingSeat]);

      // Heavy tick serialization + concurrent git limit persisted.
      const guard = JSON.parse(readFileSync(pressureGuardPath(statePath), 'utf8')) as PressureGuardState;
      expect(guard.active).toBe(true);
      expect(guard.maxConcurrentHeavyTicks).toBe(1);
      expect(guard.maxConcurrentGitOps).toBe(2);

      // Every action recorded in the resource ledger during the same tick.
      const events = readResourceLedger(ledgerPath);
      const decisions = events.filter((e): e is Extract<typeof e, { event: 'res-decision' }> => e.event === 'res-decision');
      expect(decisions.every((d) => d.at === at(0).toISOString())).toBe(true);
      expect(decisions.filter((d) => d.row.action === 'reclaim-orphan-holder').length).toBe(74);
      expect(decisions.filter((d) => d.row.action === 'update-seat').map((d) => d.row.ref)).toEqual(['seat=HAND-04 id=tui:401']);
      expect(decisions.some((d) => d.row.action === 'serialize-heavy-ticks' && d.row.ref === 'maxConcurrentHeavyTicks=1')).toBe(true);
      expect(decisions.some((d) => d.row.action === 'limit-concurrent-git' && d.row.ref === 'maxConcurrentGitOps=2')).toBe(true);

      // Next tick with healthy swap clears the pressure guard.
      const healthyRes = await runResPatrolWith({
        ...deps,
        now: () => at(5),
        processTable: () => [],
        localMemory: () => ({ memoryAvailablePercent: 87, swapUsedMb: 2_000, swapTotalMb: 14_336, memoryPressureLevel: 'normal' }),
        longLivedSeats: () => [],
      });
      expect(healthyRes.pressureReclaim).toBeNull();
      expect(existsSync(pressureGuardPath(statePath))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
