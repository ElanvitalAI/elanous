#!/usr/bin/env bun
/**
 * 디스크 관리자 손 실행 입구(DISK-STEWARD-CORE · HOST-MAINT-WINDOW-CADENCE).
 *
 *   bun scripts/disk-steward.ts run [--apply] [--json] [--repo <dir>]
 *   bun scripts/disk-steward.ts run --sweep-root <dir> --allow-top-level <name>... --candidate-pattern <regex>... --min-age-hours <n> [--apply]
 *   bun scripts/disk-steward.ts request <path> --kind <worktree|graph-context|pod-dir|tmp> [--owner o] [--reason r]
 *   bun scripts/disk-steward.ts cadence-sim --tsv <file> [--host-state-json <file>] [--msg-db <isolated-db>]
 *       [--debug-log <file>] [--inject-failure <host:stage[:day]>] [--inject-reboot <host[:day]>]
 *       [--inject-demand <trains:pods[:host:day]>] [--json]
 *
 * ⭐ `run` 은 기본 dry-run 이다 — `--apply` 를 줘야 지운다.
 * ⭐ `cadence-sim` 은 시뮬 전용이며 실호스트 drain/start/stop/레일/설치나 실운영 msg.db 를 절대 건드리지 않는다.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { requestReclaim, RECLAIM_KINDS, type ReclaimKind } from '../src/disk-steward/ledger.js';
import {
  defaultListOpenPrs,
  loadMaintCadencePolicy,
  parseMaintCadenceTsv,
  runDiskSteward,
  runMaintCadenceWeek,
  type DemandSnapshot,
  type HostRuntimeState,
  type MaintCadenceRow,
  type MaintStageName,
  type MaintWindowInjection,
} from '../src/disk-steward/steward.js';

function readFlag(args: readonly string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function readMultiFlag(args: readonly string[], name: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === name && args[i + 1] !== undefined) out.push(args[i + 1]!);
  }
  return out;
}

function defaultHostState(row: MaintCadenceRow): HostRuntimeState {
  const noteLower = row.note.toLowerCase();
  const isCloud = noteLower.includes('cloud');
  return {
    host: row.host,
    online: true,
    admissionAllowed: true,
    isCloud,
    failoverReady: row.status !== 'conditional',
    diskUsedPct: 72,
    dailyDiskGrowthPct: 6,
    gcReclaimPct: 10,
    gcReclaimBytes: 12 * 1024 * 1024 * 1024,
    trainSlotsTotal: 4,
    trainSlotsUsed: 1,
    podPoolCapacity: 6,
    podPoolUsed: 2,
    inPodPool: true,
    newTabsAllowed: true,
  };
}

function parseInjectFailure(spec: string): { host: string; stage: Exclude<MaintStageName, 'drain' | 'undrain'>; day: number } {
  const [host, stage, dayStr] = spec.split(':');
  const allowed = new Set(['disk-gc', 'repo-maint', 'rail', 'reboot', 'verify']);
  if (!host || !stage || !allowed.has(stage)) {
    throw new Error(`invalid --inject-failure "${spec}" (expected host:stage[:day])`);
  }
  const day = dayStr ? Number(dayStr) : 1;
  if (!Number.isInteger(day) || day <= 0) throw new Error(`invalid day in --inject-failure "${spec}"`);
  return { host, stage: stage as Exclude<MaintStageName, 'drain' | 'undrain'>, day };
}

function parseInjectReboot(spec: string): { host: string; day: number } {
  const [host, dayStr] = spec.split(':');
  if (!host) throw new Error(`invalid --inject-reboot "${spec}" (expected host[:day])`);
  const day = dayStr ? Number(dayStr) : 1;
  if (!Number.isInteger(day) || day <= 0) throw new Error(`invalid day in --inject-reboot "${spec}"`);
  return { host, day };
}

function parseInjectDemand(spec: string): { trains: number; pods: number; host?: string; day?: number } {
  const [trainsStr, podsStr, host, dayStr] = spec.split(':');
  const trains = Number(trainsStr);
  const pods = Number(podsStr);
  if (!Number.isInteger(trains) || trains < 0 || !Number.isInteger(pods) || pods < 0) {
    throw new Error(`invalid --inject-demand "${spec}" (expected trains:pods[:host:day])`);
  }
  const day = dayStr ? Number(dayStr) : undefined;
  if (day !== undefined && (!Number.isInteger(day) || day <= 0)) {
    throw new Error(`invalid day in --inject-demand "${spec}"`);
  }
  return { trains, pods, ...(host ? { host } : {}), ...(day !== undefined ? { day } : {}) };
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const [sub, target] = argv;
  const flag = (name: string) => readFlag(argv, name);

  if (sub === 'request') {
    const kind = flag('--kind') as ReclaimKind | undefined;
    if (!target || !kind || !(RECLAIM_KINDS as readonly string[]).includes(kind)) {
      console.error(`usage: request <abs-path> --kind <${RECLAIM_KINDS.join('|')}>`);
      return 2;
    }
    const r = requestReclaim({ path: target, kind, owner: flag('--owner'), reason: flag('--reason'), requester: 'cli:disk-steward' });
    console.log(JSON.stringify(r));
    return r.ok ? 0 : 1;
  }

  if (sub === 'run') {
    const repo = flag('--repo') ?? process.cwd();
    const sweepRoots = readMultiFlag(argv, '--sweep-root');
    const allow = readMultiFlag(argv, '--allow-top-level');
    const candidatePatterns = readMultiFlag(argv, '--candidate-pattern');
    const minAgeHours = Number(flag('--min-age-hours'));
    if ((sweepRoots.length > 0 || allow.length > 0 || candidatePatterns.length > 0) && (!sweepRoots.length || !allow.length || !candidatePatterns.length || !Number.isFinite(minAgeHours) || minAgeHours <= 0)) {
      console.error('unregistered sweep requires --sweep-root, --allow-top-level, --candidate-pattern, and positive --min-age-hours');
      return 2;
    }
    const unregisteredSweep = sweepRoots.length > 0 ? {
      roots: sweepRoots.map(path => ({ path: resolve(path), allow })),
      candidatePatterns,
      minAgeMs: minAgeHours * 60 * 60_000,
    } : undefined;
    const r = await runDiskSteward({ apply: argv.includes('--apply'), ...(unregisteredSweep ? { unregisteredSweep } : {}) }, { listOpenPrs: () => defaultListOpenPrs(repo) });
    if (argv.includes('--json')) console.log(JSON.stringify(r, null, 1));
    else {
      const { entries, ...summary } = r;
      console.log(JSON.stringify(summary));
      for (const e of entries) console.log(`${e.action}\t${e.kind}\t${e.path}\t${e.reason}`);
    }
    return r.outcome === 'pr-list-unavailable' || r.outcome === 'live-list-unavailable' || r.failed > 0 ? 1 : 0;
  }

  if (sub === 'cadence-sim') {
    const tsvPath = flag('--tsv');
    if (!tsvPath) {
      console.error('usage: disk-steward.ts cadence-sim --tsv <path> [--host-state-json <path>] [--msg-db <isolated-db>] [--debug-log <path>] [--json]');
      return 2;
    }
    const rows = parseMaintCadenceTsv(readFileSync(tsvPath, 'utf8'));
    const hostStatePath = flag('--host-state-json');
    const hostStates: HostRuntimeState[] = hostStatePath
      ? (JSON.parse(readFileSync(hostStatePath, 'utf8')) as HostRuntimeState[])
      : rows.map(defaultHostState);

    const policyPath = flag('--policy');
    const policy = loadMaintCadencePolicy(policyPath);
    const failures = readMultiFlag(argv, '--inject-failure').map(parseInjectFailure);
    const reboots = readMultiFlag(argv, '--inject-reboot').map(parseInjectReboot);
    const demands = readMultiFlag(argv, '--inject-demand').map(parseInjectDemand);

    const report = runMaintCadenceWeek(rows, hostStates, {
      policy,
      msgDbPath: flag('--msg-db'),
      debugLogPath: flag('--debug-log'),
      injectFor: (day, row): MaintWindowInjection | undefined => {
        const failMatch = failures.find((f) => f.host === row.host && f.day === day);
        const rebootMatch = reboots.find((r) => r.host === row.host && r.day === day);
        const demandMatch = demands.find((d) => (!d.host || d.host === row.host) && (!d.day || d.day === day));
        if (!failMatch && !rebootMatch && !demandMatch) return undefined;
        const demandOverride: DemandSnapshot | undefined = demandMatch
          ? { trainQueueWaiting: demandMatch.trains, podDemandExtra: demandMatch.pods }
          : undefined;
        return {
          ...(failMatch ? { failStage: failMatch.stage } : {}),
          ...(rebootMatch ? { needsReboot: true } : {}),
          ...(demandOverride ? { demandOverride } : {}),
        };
      },
    });

    if (argv.includes('--json')) {
      console.log(JSON.stringify(report, null, 1));
    } else {
      console.log(JSON.stringify({
        days: report.days,
        rowCount: report.rowCount,
        executedCount: report.executedCount,
        failedCount: report.failedCount,
        conditionalDeferredCount: report.conditionalDeferredCount,
        offlineDeferredCount: report.offlineDeferredCount,
        diskAlert90Count: report.diskAlert90Count,
        interruptionsTotal: report.interruptionsTotal,
        totalReclaimedBytes: report.totalReclaimedBytes,
        vmSupplementCount: report.vmSupplementCount,
        opMailCount: report.opMailReceipts.length,
      }));
    }
    return report.diskAlert90Count === 0 && report.interruptionsTotal === 0 ? 0 : 1;
  }

  console.error('usage: disk-steward.ts run [--apply] [--json] [--repo <dir>] | request <path> --kind <kind> | cadence-sim --tsv <path> [...]');
  return 2;
}

if (import.meta.main) {
  process.exitCode = await main();
}
