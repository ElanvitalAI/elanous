// HQ-MEMORY-PRESSURE-GUARD — RES patrol detects >=80% swap regardless of free%, reclaims orphan holders & 4d+ seats, serializes heavy ticks & limits git ops in ledger
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PatrolSeat } from '../../../res-policy/patrol.js';
import { patrolStatePath, pressureGuardPath, runResPatrolWith, type PatrolRunDeps, type PressureGuardState } from '../../../res-policy/patrol-run.js';
import { readResourceLedger, recordResDecision } from '../../../resource-ledger/resource-ledger.js';
import type { ProcRow } from '../../../tui/restart-chain.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const fail = (reason: string, diff: string) => simWorldFailure(reason, diff);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HQ-MEMORY-PRESSURE-GUARD',
    title: 'RES patrol detects >=80% swap regardless of free%, reclaims orphan holders & 4d+ seats, serializes heavy ticks & limits git ops in ledger',
    async run(ctx) {
      const now = new Date('2026-12-13T07:45:00.000Z');
      const root = ctx.universeRoot;
      const ledgerPath = join(root, 'resource-ledger', 'events.jsonl');
      const statePath = patrolStatePath(root);

      const expectedProbePids = Array.from({ length: 74 }, (_, i) => 50_000 + i);
      const probes: ProcRow[] = expectedProbePids.map((pid) => ({
        pid,
        ppid: 1,
        pgid: pid,
        stat: 'S',
        tty: '?',
        rssKb: 45_000,
        elapsedSec: 3_600,
        command: `bun /repo/src/els/holder-main.ts --state-root /tmp/els-probe-${pid} --pane p-${pid} --cwd /tmp --title probe -- sleep 60`,
      }));
      const protectedRows: ProcRow[] = [
        { pid: 60_001, ppid: 1, pgid: 60_001, stat: 'S', tty: '?', rssKb: 100_000, elapsedSec: 86_400, command: 'bun /repo/src/nexus/server.ts --state-root /tmp/nexus-test' },
        { pid: 60_002, ppid: 1, pgid: 60_002, stat: 'S', tty: '?', rssKb: 100_000, elapsedSec: 86_400, command: 'bun /repo/src/land-train-serve/main.ts --state-root /tmp/lt-test' },
        { pid: 60_003, ppid: 1, pgid: 60_003, stat: 'S', tty: '?', rssKb: 45_000, elapsedSec: 120, command: 'bun /repo/src/els/holder-main.ts --state-root /tmp/els-probe-young --pane p-y -- sleep 60' },
      ];

      const workingSeat: PatrolSeat = { id: 'tui:401', seat: 'HAND-04', ageMs: 4 * 86_400_000 + 60_000, working: true };
      const freshSeat: PatrolSeat = { id: 'tui:402', seat: 'HAND-05', ageMs: 2 * 86_400_000, working: false };
      const killedPids: number[] = [];
      const migratedSeats: string[] = [];
      const cards: Array<{ to: string; body: string }> = [];

      const deps: PatrolRunDeps = {
        now: () => now,
        config: () => ({ mode: 'live' }),
        ledger: () => readResourceLedger(ledgerPath),
        processTable: () => [...probes, ...protectedRows],
        localMemory: () => ({ memoryAvailablePercent: 87, swapUsedMb: 13_400, swapTotalMb: 14_336, memoryPressureLevel: 'normal' }),
        localHost: () => 'synthetic-host',
        inflightDir: () => join(root, 'inflight'),
        alive: () => false,
        cloud: async () => [],
        credentials: async () => [],
        statePath: () => statePath,
        applyReap: async () => ({ ok: true, detail: 'none' }),
        runVmCommand: () => ({ status: 0, output: '' }),
        recordDecision: (row, at) => recordResDecision(row, at, ledgerPath),
        postCard: (card) => cards.push(card),
        longLivedSeats: (minAgeMs) => [workingSeat, freshSeat].filter((s) => s.ageMs >= minAgeMs),
        killPid: (pid) => { killedPids.push(pid); return { ok: true, detail: `killed ${pid}` }; },
        migrateSeat: async (seat) => { migratedSeats.push(seat.seat); return { ok: true, detail: 'migrated at turn boundary' }; },
      };

      const res = await runResPatrolWith(deps);
      ctx.recorder.event('res-patrol.tick', { mode: res.mode, findings: res.findings.length, carded: cards.length });

      const memFinding = res.findings.find((f) => (f.rule === 'memory-low' || f.rule === 'memory-warn') && (f.severity === 'warn' || f.severity === 'critical'));
      if (!memFinding) return fail('missing-memory-finding', JSON.stringify(res.findings));
      if (cards.length !== 1) return fail('missing-patrol-card', `cards=${cards.length}`);
      if (killedPids.length !== 74 || killedPids.some((pid, i) => pid !== expectedProbePids[i])) {
        return fail('orphan-reclaim-mismatch', `killed=${killedPids.length}`);
      }
      if (migratedSeats.length !== 1 || migratedSeats[0] !== 'HAND-04') {
        return fail('seat-migrate-mismatch', JSON.stringify(migratedSeats));
      }

      const guardFile = pressureGuardPath(statePath);
      if (!existsSync(guardFile)) return fail('missing-pressure-guard', guardFile);
      const guard = JSON.parse(readFileSync(guardFile, 'utf8')) as PressureGuardState;
      if (!guard.active || guard.maxConcurrentHeavyTicks !== 1 || guard.maxConcurrentGitOps !== 2) {
        return fail('pressure-guard-mismatch', JSON.stringify(guard));
      }

      const events = readResourceLedger(ledgerPath);
      const decisions = events.filter((e): e is Extract<typeof e, { event: 'res-decision' }> => e.event === 'res-decision');
      const tickIso = now.toISOString();
      const sameTick = decisions.filter((d) => d.at === tickIso);
      const orphanCount = sameTick.filter((d) => d.row.action === 'reclaim-orphan-holder').length;
      const seatCount = sameTick.filter((d) => d.row.action === 'update-seat' && d.row.ref === 'seat=HAND-04 id=tui:401').length;
      const heavyCap = sameTick.some((d) => d.row.action === 'serialize-heavy-ticks' && d.row.ref === 'maxConcurrentHeavyTicks=1');
      const gitCap = sameTick.some((d) => d.row.action === 'limit-concurrent-git' && d.row.ref === 'maxConcurrentGitOps=2');
      if (orphanCount !== 74 || seatCount !== 1 || !heavyCap || !gitCap) {
        return fail('ledger-actions-incomplete', JSON.stringify({ orphanCount, seatCount, heavyCap, gitCap }));
      }

      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 1, costUsd: 0, timeMs: 1 });
      return { ok: true };
    },
  },
];
