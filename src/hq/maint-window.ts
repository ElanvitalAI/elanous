/**
 * HQ-DAILY-MAINT-WINDOW (0.4.3 P0 · GUARDIAN):
 * Declarative daily HQ maintenance window orchestrator backed by `graphs/hq/maint-window.yaml`
 * and `graphs/policies/hq-maint-window.yaml`, reusing `HQ-MOVE-AS-GRAPH` (`runHqMoveGraph`)
 * for planned promote (`promote --partial --planned`) and handback to the primary HQ host.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { InProcessHandler } from '../graph-runner/in-process-registry.js';
import { runGraph } from '../graph-runner/runner.js';
import { runHqMoveGraph, type HqMovePorts, type HqMoveResult } from './promote.js';

const REPO_ROOT = resolve(import.meta.dir, '../..');
export const HQ_MAINT_POLICY_PATH = resolve(REPO_ROOT, 'graphs/policies/hq-maint-window.yaml');
export const HQ_MAINT_GRAPH_PATH = resolve(REPO_ROOT, 'graphs/hq/maint-window.yaml');

const kstOffsetMs = 9 * 3_600_000; // 출처: 내부 문서 `CONDUCTOR` (UTC+9 KST offset)
const hoursPerDay = 24; // 출처: 내부 문서 `CONDUCTOR` (24-hour clock)

export interface AvoidWindowKst {
  readonly id: string;
  readonly startHour: number;
  readonly endHour: number;
}

export interface HqMaintWindowPolicy {
  readonly owner: string;
  readonly primaryHost: string;
  readonly standbyHost: string;
  readonly promoteMode: 'partial-planned' | 'full-planned';
  readonly cron: string;
  readonly windowHourKst: number;
  readonly windowMinuteKst: number;
  readonly maxDurationMin: number;
  readonly avoidWindowsKst: readonly AvoidWindowKst[];
  readonly worktreeCleanup: {
    readonly pruneMerged: boolean;
    readonly pruneOrphan: boolean;
    readonly protectOpenPrs: boolean;
    readonly protectActiveRuns: boolean;
  };
  readonly gitRefCleanup: {
    readonly remotePrune: boolean;
    readonly geometricRepack: boolean;
    readonly pruneStaleMergedBranches: boolean;
    readonly protectOpenPrs: boolean;
    readonly protectActiveWorktrees: boolean;
    readonly protectQueuedTrains: boolean;
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const bool = (v: unknown, dflt: boolean): boolean => (typeof v === 'boolean' ? v : dflt);
const intIn = (v: unknown, lo: number, hi: number): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : null;

export function parseHqMaintWindowPolicy(text: string): { policy: HqMaintWindowPolicy | null; errors: string[] } {
  const errors: string[] = [];
  let doc: unknown;
  try {
    doc = parseYaml(text);
  } catch (e) {
    return { policy: null, errors: [`yaml parse error: ${e instanceof Error ? e.message : String(e)}`] };
  }
  if (!isObj(doc)) return { policy: null, errors: ['policy must be a YAML mapping'] };

  const owner = str(doc.owner).toUpperCase();
  const primaryHost = str(doc.primary_host) || str(doc.primary_role);
  const standbyHost = str(doc.standby_host) || str(doc.standby_role);
  const promoteMode = str(doc.promote_mode);
  if (!owner) errors.push('owner is required');
  if (!primaryHost) errors.push('primary_host or primary_role is required');
  if (!standbyHost || standbyHost === primaryHost) errors.push('standby_host/standby_role must differ from primary');
  if (promoteMode !== 'partial-planned' && promoteMode !== 'full-planned') {
    errors.push('promote_mode must be partial-planned | full-planned');
  }

  const sched = isObj(doc.schedule) ? doc.schedule : null;
  const cron = sched ? str(sched.cron) : '';
  const windowHourKst = sched ? intIn(sched.window_hour_kst, 0, hoursPerDay - 1) : null;
  const windowMinuteKst = sched ? intIn(sched.window_minute_kst, 0, 59) : null; // 출처: 내부 문서 `CONDUCTOR` (minutes 0..59)
  const maxDurationMin = sched && typeof sched.max_duration_min === 'number' && sched.max_duration_min > 0 ? sched.max_duration_min : null;
  if (!cron) errors.push('schedule.cron is required');
  if (windowHourKst === null) errors.push('schedule.window_hour_kst must be 0..23');
  if (windowMinuteKst === null) errors.push('schedule.window_minute_kst must be 0..59');
  if (maxDurationMin === null) errors.push('schedule.max_duration_min must be positive');

  const avoidWindowsKst: AvoidWindowKst[] = [];
  if (Array.isArray(doc.avoid_windows_kst)) {
    for (const [idx, raw] of doc.avoid_windows_kst.entries()) {
      if (!isObj(raw)) {
        errors.push(`avoid_windows_kst[${idx}] must be a mapping`);
        continue;
      }
      const id = str(raw.id);
      const startHour = intIn(raw.start_hour, 0, hoursPerDay - 1);
      const endHour = intIn(raw.end_hour, 0, hoursPerDay);
      if (!id || startHour === null || endHour === null) {
        errors.push(`avoid_windows_kst[${idx}] requires id, start_hour, end_hour`);
        continue;
      }
      avoidWindowsKst.push({ id, startHour, endHour });
    }
  }

  const wt = isObj(doc.worktree_cleanup) ? doc.worktree_cleanup : {};
  const gr = isObj(doc.git_ref_cleanup) ? doc.git_ref_cleanup : {};

  if (errors.length > 0) return { policy: null, errors };
  return {
    policy: {
      owner,
      primaryHost,
      standbyHost,
      promoteMode: promoteMode as 'partial-planned' | 'full-planned',
      cron,
      windowHourKst: windowHourKst!,
      windowMinuteKst: windowMinuteKst!,
      maxDurationMin: maxDurationMin!,
      avoidWindowsKst,
      worktreeCleanup: {
        pruneMerged: bool(wt.prune_merged, true),
        pruneOrphan: bool(wt.prune_orphan, true),
        protectOpenPrs: bool(wt.protect_open_prs, true),
        protectActiveRuns: bool(wt.protect_active_runs, true),
      },
      gitRefCleanup: {
        remotePrune: bool(gr.remote_prune, true),
        geometricRepack: bool(gr.geometric_repack, true),
        pruneStaleMergedBranches: bool(gr.prune_stale_merged_branches, true),
        protectOpenPrs: bool(gr.protect_open_prs, true),
        protectActiveWorktrees: bool(gr.protect_active_worktrees, true),
        protectQueuedTrains: bool(gr.protect_queued_trains, true),
      },
    },
    errors: [],
  };
}

export function loadHqMaintWindowPolicy(path = HQ_MAINT_POLICY_PATH): HqMaintWindowPolicy {
  if (!existsSync(path)) throw new Error(`hq-maint-window policy not found: ${path}`);
  const parsed = parseHqMaintWindowPolicy(readFileSync(path, 'utf8'));
  if (!parsed.policy) throw new Error(`invalid hq-maint-window policy: ${parsed.errors.join('; ')}`);
  return parsed.policy;
}

export function kstHourOf(now: Date): number {
  return new Date(now.getTime() + kstOffsetMs).getUTCHours();
}

export function checkMaintWindowAllowed(
  policy: HqMaintWindowPolicy,
  now: Date,
): { allowed: true; kstHour: number } | { allowed: false; kstHour: number; blockedByWindow: string } {
  const kstHour = kstHourOf(now);
  for (const w of policy.avoidWindowsKst) {
    const inside =
      w.startHour <= w.endHour
        ? kstHour >= w.startHour && kstHour < w.endHour
        : kstHour >= w.startHour || kstHour < w.endHour;
    if (inside) return { allowed: false, kstHour, blockedByWindow: w.id };
  }
  return { allowed: true, kstHour };
}

export interface WorktreeEntry {
  readonly path: string;
  readonly branch: string | null;
  readonly merged: boolean;
  readonly orphan: boolean;
}

export interface WorktreeCleanupPlan {
  readonly removable: readonly WorktreeEntry[];
  readonly protectedEntries: readonly { readonly entry: WorktreeEntry; readonly reason: string }[];
}

/** Pure guarded worktree cleanup planner: never removes open-PR or active-run worktrees. */
export function planWorktreeCleanup(
  entries: readonly WorktreeEntry[],
  guards: {
    readonly openPrBranches: ReadonlySet<string>;
    readonly activeRunPaths: ReadonlySet<string>;
    readonly policy: HqMaintWindowPolicy['worktreeCleanup'];
  },
): WorktreeCleanupPlan {
  const removable: WorktreeEntry[] = [];
  const protectedEntries: Array<{ entry: WorktreeEntry; reason: string }> = [];
  for (const entry of entries) {
    if (guards.policy.protectActiveRuns && guards.activeRunPaths.has(entry.path)) {
      protectedEntries.push({ entry, reason: 'active-run' });
      continue;
    }
    if (guards.policy.protectOpenPrs && entry.branch && guards.openPrBranches.has(entry.branch)) {
      protectedEntries.push({ entry, reason: 'open-pr' });
      continue;
    }
    if ((guards.policy.pruneMerged && entry.merged) || (guards.policy.pruneOrphan && entry.orphan)) {
      removable.push(entry);
    } else {
      protectedEntries.push({ entry, reason: 'unmerged-active' });
    }
  }
  return { removable, protectedEntries };
}

export interface GitRefEntry {
  readonly name: string;
  readonly merged: boolean;
  readonly stale: boolean;
}

export interface GitRefCleanupPlan {
  readonly removable: readonly GitRefEntry[];
  readonly protectedRefs: readonly { readonly entry: GitRefEntry; readonly reason: string }[];
}

const ALWAYS_PROTECTED_REFS = new Set(['refs/heads/main', 'refs/remotes/origin/main', 'HEAD']);

/** Pure guarded git ref cleanup planner: never deletes main, open-PR, active-worktree, or queued-train refs. */
export function planGitRefCleanup(
  refs: readonly GitRefEntry[],
  guards: {
    readonly openPrRefs: ReadonlySet<string>;
    readonly activeWorktreeRefs: ReadonlySet<string>;
    readonly queuedTrainRefs: ReadonlySet<string>;
    readonly policy: HqMaintWindowPolicy['gitRefCleanup'];
  },
): GitRefCleanupPlan {
  const removable: GitRefEntry[] = [];
  const protectedRefs: Array<{ entry: GitRefEntry; reason: string }> = [];
  for (const entry of refs) {
    if (ALWAYS_PROTECTED_REFS.has(entry.name)) {
      protectedRefs.push({ entry, reason: 'main-ref' });
      continue;
    }
    if (guards.policy.protectOpenPrs && guards.openPrRefs.has(entry.name)) {
      protectedRefs.push({ entry, reason: 'open-pr' });
      continue;
    }
    if (guards.policy.protectActiveWorktrees && guards.activeWorktreeRefs.has(entry.name)) {
      protectedRefs.push({ entry, reason: 'active-worktree' });
      continue;
    }
    if (guards.policy.protectQueuedTrains && guards.queuedTrainRefs.has(entry.name)) {
      protectedRefs.push({ entry, reason: 'queued-train' });
      continue;
    }
    if (guards.policy.pruneStaleMergedBranches && entry.merged && entry.stale) {
      removable.push(entry);
    } else {
      protectedRefs.push({ entry, reason: 'active-ref' });
    }
  }
  return { removable, protectedRefs };
}

export interface MaintWorktreeResult {
  readonly ok: boolean;
  readonly before: number;
  readonly after: number;
  readonly removed: readonly string[];
  readonly protectedCount: number;
  readonly measurement: string;
}

export interface MaintGitRefResult {
  readonly ok: boolean;
  readonly before: number;
  readonly after: number;
  readonly deleted: readonly string[];
  readonly protectedCount: number;
  readonly remotePruned: boolean;
  readonly repacked: boolean;
  readonly measurement: string;
}

export interface HqMaintWindowPorts {
  readonly promoteMovePorts: HqMovePorts;
  readonly handbackMovePorts: HqMovePorts;
  readonly cleanWorktrees: (ctx: { primaryHost: string; dryRun: boolean; policy: HqMaintWindowPolicy }) => MaintWorktreeResult | Promise<MaintWorktreeResult>;
  readonly cleanGitRefs: (ctx: { primaryHost: string; dryRun: boolean; policy: HqMaintWindowPolicy }) => MaintGitRefResult | Promise<MaintGitRefResult>;
  readonly readLeaseHolder: () => string | null;
}

export interface HqMaintWindowReceipt {
  readonly nodeId: string;
  readonly status: 'done' | 'skipped' | 'dry-run' | 'failed';
  readonly measurement: string;
  readonly at: string;
}

export interface HqMaintWindowResult {
  readonly ok: boolean;
  readonly skipped: boolean;
  readonly graphStatus: string;
  readonly path: readonly string[];
  readonly promoteResult: HqMoveResult | null;
  readonly handbackResult: HqMoveResult | null;
  readonly worktrees: { readonly before: number; readonly after: number; readonly removed: readonly string[]; readonly protectedCount: number } | null;
  readonly refs: { readonly before: number; readonly after: number; readonly deleted: readonly string[]; readonly protectedCount: number; readonly remotePruned: boolean; readonly repacked: boolean } | null;
  readonly finalLeaseHolder: string | null;
  readonly ledgerPath: string;
  readonly receipts: readonly HqMaintWindowReceipt[];
}

export async function runHqMaintWindowGraph(options: {
  readonly policy?: HqMaintWindowPolicy;
  readonly graphPath?: string;
  readonly runsRoot: string;
  readonly dryRun?: boolean;
  readonly now?: () => Date;
  readonly ports: HqMaintWindowPorts;
}): Promise<HqMaintWindowResult> {
  const policy = options.policy ?? loadHqMaintWindowPolicy();
  const graphPath = options.graphPath ?? HQ_MAINT_GRAPH_PATH;
  const dryRun = options.dryRun === true;
  const now = options.now ?? (() => new Date());
  const runId = `hq-maint-${now().getTime()}`;
  const ledgerPath = join(options.runsRoot, `${runId}.maint.jsonl`);

  const receipts: HqMaintWindowReceipt[] = [];
  let skippedByWindow = false;
  let promoteResult: HqMoveResult | null = null;
  let handbackResult: HqMoveResult | null = null;
  let worktrees: HqMaintWindowResult['worktrees'] = null;
  let refs: HqMaintWindowResult['refs'] = null;

  const record = (nodeId: string, status: HqMaintWindowReceipt['status'], measurement: string) => {
    const r: HqMaintWindowReceipt = { nodeId, status, measurement, at: now().toISOString() };
    receipts.push(r);
    mkdirSync(dirname(ledgerPath), { recursive: true, mode: 0o700 });
    appendFileSync(ledgerPath, `${JSON.stringify({ runId, primaryHost: policy.primaryHost, standbyHost: policy.standbyHost, dryRun, ...r })}\n`, { mode: 0o600 });
  };

  const inProcessHandlers: Record<string, InProcessHandler> = {
    'hq-maint-window-guard': async () => {
      const check = checkMaintWindowAllowed(policy, now());
      if (!check.allowed) {
        skippedByWindow = true;
        record('window-guard', 'skipped', `kstHour=${check.kstHour} blocked by blackout window ${check.blockedByWindow}`);
        return { ok: true, outcome: 'skip', result: check };
      }
      record('window-guard', dryRun ? 'dry-run' : 'done', `kstHour=${check.kstHour} allowed (mode=${policy.promoteMode})`);
      return { ok: true, outcome: 'ok', result: check };
    },
    'hq-maint-promote-planned': async () => {
      promoteResult = await runHqMoveGraph({
        to: policy.standbyHost,
        direction: 'promote',
        dryRun,
        runsRoot: join(options.runsRoot, 'move-promote'),
        now,
        ports: options.ports.promoteMovePorts,
      });
      record(
        'promote-planned',
        promoteResult.ok ? (dryRun ? 'dry-run' : 'done') : 'failed',
        `promote --partial --planned to=${policy.standbyHost} ok=${promoteResult.ok} run=${promoteResult.graphRunId}`,
      );
      return { ok: true, outcome: promoteResult.ok ? 'ok' : 'fail', result: { ok: promoteResult.ok } };
    },
    'hq-maint-worktrees': async () => {
      const r = await options.ports.cleanWorktrees({ primaryHost: policy.primaryHost, dryRun, policy });
      worktrees = { before: r.before, after: r.after, removed: r.removed, protectedCount: r.protectedCount };
      record(
        'maint-worktrees',
        r.ok ? (dryRun ? 'dry-run' : 'done') : 'failed',
        `worktrees ${r.before}->${r.after} removed=${r.removed.length} protected=${r.protectedCount} · ${r.measurement}`,
      );
      return { ok: true, outcome: r.ok ? 'ok' : 'fail', result: r };
    },
    'hq-maint-git-refs': async () => {
      const r = await options.ports.cleanGitRefs({ primaryHost: policy.primaryHost, dryRun, policy });
      refs = {
        before: r.before,
        after: r.after,
        deleted: r.deleted,
        protectedCount: r.protectedCount,
        remotePruned: r.remotePruned,
        repacked: r.repacked,
      };
      record(
        'maint-git-refs',
        r.ok ? (dryRun ? 'dry-run' : 'done') : 'failed',
        `refs ${r.before}->${r.after} deleted=${r.deleted.length} protected=${r.protectedCount} remotePrune=${r.remotePruned} repack=${r.repacked} · ${r.measurement}`,
      );
      return { ok: true, outcome: r.ok ? 'ok' : 'fail', result: r };
    },
    'hq-maint-handback': async () => {
      handbackResult = await runHqMoveGraph({
        to: policy.primaryHost,
        direction: 'handback',
        dryRun,
        runsRoot: join(options.runsRoot, 'move-handback'),
        now,
        ports: options.ports.handbackMovePorts,
      });
      const holder = options.ports.readLeaseHolder();
      const verified = handbackResult.ok && (dryRun || holder === policy.primaryHost);
      record(
        'handback-primary',
        verified ? (dryRun ? 'dry-run' : 'done') : 'failed',
        `handback to=${policy.primaryHost} ok=${handbackResult.ok} leaseHolder=${holder ?? 'none'}`,
      );
      return { ok: true, outcome: verified ? 'ok' : 'fail', result: { ok: verified, holder } };
    },
  };

  const graphRun = await runGraph(graphPath, {
    deps: { root: options.runsRoot, inProcessHandlers },
    quiet: true,
  });

  const finalLeaseHolder = options.ports.readLeaseHolder();
  return {
    ok: graphRun.status === 'done' && !skippedByWindow,
    skipped: skippedByWindow,
    graphStatus: graphRun.status,
    path: graphRun.path,
    promoteResult,
    handbackResult,
    worktrees,
    refs,
    finalLeaseHolder,
    ledgerPath,
    receipts,
  };
}
