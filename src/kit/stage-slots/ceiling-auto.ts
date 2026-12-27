// STAGE-CEILING-RAISES-ITSELF — guardian automatic stage-slot ceiling raise and rollback via ops-values.
//
// S: A cap-bound desk lane (e.g. cheap-check ceiling 8 while queue 71 and host room 14) sits at its fixed ceiling
//    even when hosts have spare capacity.
// C: Raising the ceiling blindly can overload HQ, exhaust GitHub budget, or feed slots that just time out.
// Q: How does the guardian raise a cap-bound lane's stage-slot ceiling by one step with an expiry and roll it back
//    when throughput does not improve or safety bounds trip?
// A: reconcileStageCeilings() reads desk last-scale.json, desk jobs (20m finished checks & timeout share),
//    guardian last-pulse.json (HQ load), and GitHub budget share; raises ceiling by one step through setOpsValue()
//    with untilMs + restorePrevious: true; and reverts on no gain after 20m, rising timeout share, HQ overload,
//    or low GitHub budget.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { liveHqLoadPolicy } from '../../hq/load-policy.js';
import type { HqLoadReceipt } from '../../hq/load-receipt.js';
import { fileDeskStore, isInfraOutcome, type Job } from '../gate-desk/index.js';
import { deskRoot, loadJobKinds } from '../gate-desk/live.js';
import { ruleFor } from '../ops-values/index.js';
import { setOpsValue, unsetOpsValue } from '../ops-values/door.js';
import { loadOpsRegistry, opsRegistryPath, repoRoot, resolveOpsValues } from '../ops-values/reader.js';
import { rowLive } from '../ops-values/index.js';
import type { Stage } from './policy.js';
import { liveLandGhShareLeft, liveStageSlotsPolicy, stageSlotsPolicyPath } from './live.js';

const MIN_MS = 60_000;
const TIMEOUT_WHY = /\b(?:timeout|etimedout|remote-run-timeout)\b|timed\s*out|past timeout|changed-tsc=124\b/iu;

export interface CeilingAutoEntry {
  readonly stage: Stage;
  readonly key: string;
  readonly prevCeiling: number;
  readonly newCeiling: number;
  readonly prevUntilMs: number | null;
  readonly raisedAt: number;
  readonly untilMs: number;
  readonly measureAfterMs: number;
  readonly baselineFinished20m: number;
  readonly baselineTimeoutShare: number;
}

export interface CeilingAutoState {
  readonly schema: 1;
  readonly active: Record<string, CeilingAutoEntry>;
}

export interface ReconcileStageCeilingsOpts {
  readonly stateRoot?: string;
  readonly root?: string;
  readonly now?: number;
  readonly ttlMin?: number;
  readonly evalWindowMin?: number;
  readonly maxTimeoutShare?: number;
  readonly ghMinShareLeft?: number;
  readonly ghShareLeft?: number | null;
}

export const ceilingAutoStatePath = (stateRoot = elanousStateRoot()): string =>
  join(stateRoot, 'loop-agents', 'guardian', 'ceiling-auto.json');

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return null;
  }
}

function readCeilingState(stateRoot: string): CeilingAutoState {
  const raw = readJson<Partial<CeilingAutoState>>(ceilingAutoStatePath(stateRoot));
  if (raw?.schema === 1 && raw.active && typeof raw.active === 'object' && !Array.isArray(raw.active)) {
    return { schema: 1, active: { ...raw.active } };
  }
  return { schema: 1, active: {} };
}

function writeCeilingState(stateRoot: string, state: CeilingAutoState): void {
  const path = ceilingAutoStatePath(stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(tmp, path);
}

export function isTimeoutJob(job: Pick<Job, 'status' | 'result'>): boolean {
  if (job.status === 'lost') return true;
  if (job.status === 'failed' && TIMEOUT_WHY.test(job.result?.why ?? '')) return true;
  return false;
}

export interface WindowMetrics {
  readonly finished: number;
  readonly timeouts: number;
  readonly ended: number;
  readonly timeoutShare: number;
}

export function measureWindowJobs(jobs: readonly Job[], jobKind: string, now: number, windowMin: number): WindowMetrics {
  const cutoff = now - windowMin * MIN_MS;
  let finished = 0;
  let timeouts = 0;
  let ended = 0;
  for (const j of jobs) {
    if (j.kind !== jobKind || !j.endedAt) continue;
    const endMs = Date.parse(j.endedAt);
    if (!Number.isFinite(endMs) || endMs <= cutoff || endMs > now) continue;
    if (isTimeoutJob(j)) {
      timeouts += 1;
      ended += 1;
      continue;
    }
    if (isInfraOutcome(j)) continue;
    ended += 1;
    if (j.status === 'done' || j.status === 'failed') finished += 1;
  }
  return {
    finished,
    timeouts,
    ended,
    timeoutShare: ended > 0 ? timeouts / ended : 0,
  };
}

function isHqOverloaded(stateRoot: string): boolean {
  const pulse = readJson<{ hqLoad?: HqLoadReceipt }>(join(stateRoot, 'loop-agents', 'guardian', 'last-pulse.json'));
  const hq = pulse?.hqLoad;
  if (!hq) return false;
  const maxPerCpu = liveHqLoadPolicy()?.maxPerCpu ?? 1;
  if (typeof hq.ratio === 'number' && Number.isFinite(hq.ratio) && hq.ratio > maxPerCpu) return true;
  if (typeof hq.anywhereProcesses === 'number' && hq.anywhereProcesses > 0) return true;
  return false;
}

interface DeskScaleLane {
  readonly lane?: string;
  readonly jobKind?: string;
  readonly capBound?: boolean;
  readonly hostRoom?: number;
  readonly capRoom?: number | null;
  readonly queued?: number;
  readonly oldestAgeMin?: number;
}

async function revertCeiling(
  entry: CeilingAutoEntry,
  reason: string,
  opts: { root: string; stateRoot: string; now: number },
): Promise<boolean> {
  const resolved = resolveOpsValues(opts.stateRoot);
  const current = resolved.rows.find(r => r.key === entry.key) ?? null;
  if (!current || !rowLive(current, opts.now) || current.by !== 'GUARDIAN' || current.value !== entry.newCeiling) {
    return true;
  }
  if (current.previous && rowLive(current.previous, opts.now)) {
    const out = await setOpsValue(
      {
        key: entry.key,
        value: current.previous.value,
        by: 'GUARDIAN',
        why: reason,
        ...(entry.prevUntilMs && entry.prevUntilMs > opts.now ? { untilMs: entry.prevUntilMs } : {}),
      },
      { root: opts.root, stateRoot: opts.stateRoot, now: new Date(opts.now) },
    );
    return out.ok;
  }
  const out = await unsetOpsValue(entry.key, 'GUARDIAN', reason, {
    root: opts.root,
    stateRoot: opts.stateRoot,
    now: new Date(opts.now),
  });
  return out.ok;
}

/**
 * Reconcile automatic stage-slot ceiling raises and rollbacks for cap-bound desk lanes.
 * Runs under a desk lock so concurrent ticks never double-raise or drop state.
 */
export async function reconcileStageCeilings(opts: ReconcileStageCeilingsOpts = {}): Promise<string[]> {
  const stateRoot = opts.stateRoot ?? elanousStateRoot();
  const root = opts.root ?? repoRoot();
  const now = opts.now ?? Date.now();

  const desk = fileDeskStore(deskRoot(stateRoot));
  return desk.withLock('ceiling-auto', async () => {
    const actions: string[] = [];
    const { reg } = loadOpsRegistry(opsRegistryPath(root));
    if (!reg) return actions;

    const policy = liveStageSlotsPolicy(opts.root ? stageSlotsPolicyPath(opts.root) : stageSlotsPolicyPath(), { stateRoot, now });
    if (!policy.ceilingAuto) throw new Error('stage-slots policy: ceiling_auto missing');
    const ttlMin = opts.ttlMin ?? policy.ceilingAuto.ttlMin;
    const evalWindowMin = opts.evalWindowMin ?? policy.ceilingAuto.evalWindowMin;
    const maxTimeoutShare = opts.maxTimeoutShare ?? policy.ceilingAuto.maxTimeoutShare;
    const defaultGhFloor = policy.ceilingAuto.ghMinShareLeft;
    const kinds = loadJobKinds();
    const jobsReady = existsSync(join(desk.root, 'jobs'));
    const jobs = jobsReady ? desk.list() : [];
    const hqOver = isHqOverloaded(stateRoot);
    const ghShareLeft = opts.ghShareLeft !== undefined ? opts.ghShareLeft : liveLandGhShareLeft();
    const state = readCeilingState(stateRoot);

    // 1. Evaluate active guardian ceiling raises for expiry or rollback.
    const revertedStages = new Set<Stage>();
    for (const [stageKey, entry] of Object.entries(state.active)) {
      if (now >= entry.untilMs) {
        delete state.active[stageKey];
        actions.push(`ceiling-auto ${stageKey}: expired (${entry.newCeiling}→${entry.prevCeiling})`);
        continue;
      }
      const stagePolicy = policy.stages[entry.stage];
      const jobKind = stagePolicy?.demand?.jobKind;
      if (!stagePolicy || !jobKind) {
        delete state.active[stageKey];
        continue;
      }
      const ghFloor = opts.ghMinShareLeft ?? (stagePolicy.ghMinShareLeft > 0 ? stagePolicy.ghMinShareLeft : defaultGhFloor);
      const ghLow = ghShareLeft !== null && (ghShareLeft <= 0 || ghShareLeft < ghFloor);
      const metrics = jobsReady ? measureWindowJobs(jobs, jobKind, now, evalWindowMin) : null;

      let revertWhy: string | null = null;
      if (hqOver) {
        revertWhy = 'HQ load exceeded threshold; reverting stage ceiling';
      } else if (ghLow) {
        revertWhy = `GitHub budget ${Math.round((ghShareLeft ?? 0) * 100)}% below floor ${Math.round(ghFloor * 100)}%; reverting stage ceiling`;
      } else if (metrics && metrics.timeouts > 0 && metrics.timeoutShare > entry.baselineTimeoutShare) {
        revertWhy = `timeout share rose (${Math.round(entry.baselineTimeoutShare * 100)}%→${Math.round(metrics.timeoutShare * 100)}%); reverting stage ceiling`;
      } else if (now >= entry.measureAfterMs && metrics && metrics.finished <= entry.baselineFinished20m) {
        revertWhy = `finished checks per ${evalWindowMin}m did not increase (${metrics.finished} <= ${entry.baselineFinished20m}); reverting stage ceiling`;
      }

      if (revertWhy) {
        const ok = await revertCeiling(entry, revertWhy, { root, stateRoot, now });
        if (ok) {
          delete state.active[stageKey];
          revertedStages.add(entry.stage);
          actions.push(`ceiling-auto ${stageKey}: reverted ${entry.newCeiling}→${entry.prevCeiling} (${revertWhy})`);
        }
      }
    }

    // 2. Check cap-bound desk lanes for eligible one-step ceiling raises.
    const lastScale = readJson<{ at?: string; lanes?: DeskScaleLane[] }>(join(desk.root, 'last-scale.json'));
    const scaleAt = typeof lastScale?.at === 'string' ? Date.parse(lastScale.at) : NaN;
    const scaleFresh = Number.isFinite(scaleAt) && scaleAt <= now + MIN_MS && now - scaleAt <= policy.snapshotMaxAgeMin * MIN_MS;
    if (scaleFresh && Array.isArray(lastScale?.lanes) && jobsReady && !hqOver) {
      const resolved = resolveOpsValues(stateRoot);
      for (const laneRow of lastScale.lanes) {
        if (laneRow.jobKind !== undefined || typeof laneRow.lane !== 'string') continue;
        if (laneRow.capBound !== true) continue;
        const hostRoom = typeof laneRow.hostRoom === 'number' && Number.isFinite(laneRow.hostRoom) ? laneRow.hostRoom : 0;
        const queued = typeof laneRow.queued === 'number' && Number.isFinite(laneRow.queued) ? laneRow.queued : 0;
        if (hostRoom <= 0 || queued <= 0) continue;

        const stage = (Object.entries(policy.stages) as [Stage, typeof policy.stages[Stage]][]).find(([, p]) => {
          const jk = p?.demand?.queue === 'desk' ? p.demand.jobKind : null;
          return jk && kinds.kinds.get(jk)?.lane === laneRow.lane;
        })?.[0];
        if (!stage || state.active[stage] || revertedStages.has(stage)) continue;

        const stagePolicy = policy.stages[stage];
        const jobKind = stagePolicy?.demand?.jobKind;
        if (!stagePolicy || !jobKind) continue;

        const oldestAgeMin = typeof laneRow.oldestAgeMin === 'number' && Number.isFinite(laneRow.oldestAgeMin) ? laneRow.oldestAgeMin : 0;
        if (stagePolicy.sustainMin > 0 && oldestAgeMin < stagePolicy.sustainMin) continue;

        const ghFloor = opts.ghMinShareLeft ?? (stagePolicy.ghMinShareLeft > 0 ? stagePolicy.ghMinShareLeft : defaultGhFloor);
        if (ghShareLeft !== null && (ghShareLeft <= 0 || ghShareLeft < ghFloor)) continue;

        const metrics = measureWindowJobs(jobs, jobKind, now, evalWindowMin);
        if (metrics.timeouts > 0 && (metrics.finished === 0 || metrics.timeoutShare >= maxTimeoutShare)) {
          actions.push(`ceiling-auto ${stage}: skipped (occupied slots ending in timeouts: ${metrics.timeouts}/${metrics.ended})`);
          continue;
        }

        const key = `stage-slots.yaml#stages.${stage}.ceiling`;
        const rule = ruleFor(reg, key);
        if (!rule) continue;
        const prevCeiling = stagePolicy.ceiling;
        const step = Math.max(1, stagePolicy.stepUp ?? 1);
        const nextCeiling = rule.max !== undefined ? Math.min(rule.max, prevCeiling + step) : prevCeiling + step;
        if (nextCeiling <= prevCeiling) continue;

        const untilMs = now + ttlMin * MIN_MS;
        const existingRow = resolved.rows.find(r => r.key === key && rowLive(r, now)) ?? null;
        if (existingRow?.by === 'GUARDIAN') continue;
        const prevUntilMs = existingRow?.until ? Date.parse(existingRow.until) : null;
        const out = await setOpsValue(
          {
            key,
            value: nextCeiling,
            by: 'GUARDIAN',
            why: `cap-bound lane ${laneRow.lane} (queued ${queued}, hostRoom ${hostRoom}) raised ${prevCeiling}→${nextCeiling}`,
            untilMs,
            restorePrevious: true,
          },
          { root, stateRoot, now: new Date(now) },
        );
        if (out.ok) {
          state.active[stage] = {
            stage,
            key,
            prevCeiling,
            newCeiling: nextCeiling,
            prevUntilMs: prevUntilMs && Number.isFinite(prevUntilMs) ? prevUntilMs : null,
            raisedAt: now,
            untilMs,
            measureAfterMs: now + evalWindowMin * MIN_MS,
            baselineFinished20m: metrics.finished,
            baselineTimeoutShare: metrics.timeoutShare,
          };
          actions.push(`ceiling-auto ${stage}: raised ${prevCeiling}→${nextCeiling} until ${new Date(untilMs).toISOString()}`);
        }
      }
    }

    writeCeilingState(stateRoot, state);
    return actions;
  });
}
