// HANDS-OFF-VALUES-TUNE-THEMSELVES — per-organ automatic tuning of slot counts and concurrency via ops-values.
//
// S: Each organ (GATE-DESK, REVIEW-LOOP, RUN-DOCTOR, RELEASE-ROCKET, GUARDIAN) owns its own stage slot/concurrency values.
// C: Raising blindly can overload HQ or increase failures; a change that does not help should not stick.
// Q: How does each organ raise its own value while wait falls, lower it when load or failures rise, and roll back unhelpful changes?
// A: reconcileOrganValues() runs under a desk lock, reads fresh stage-slots/desk/pulse metrics per organ, never touches money/secret/permission
//    keys, adjusts only that organ's owned key via setOpsValue(by: organ, restorePrevious: true), and restores the previous value if
//    measured performance does not improve.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { liveHqLoadPolicy } from '../../hq/load-policy.js';
import type { HqLoadReceipt } from '../../hq/load-receipt.js';
import { fileDeskStore, isInfraOutcome, type Job } from '../gate-desk/index.js';
import { deskRoot, loadJobKinds } from '../gate-desk/live.js';
import { isProtectedOpsKey, isSecretOrPermissionKey, rowLive, ruleFor } from '../ops-values/index.js';
import { setOpsValue, unsetOpsValue } from '../ops-values/door.js';
import { invalidateOpsValues, loadOpsRegistry, opsRegistryPath, repoRoot, resolveOpsValues } from '../ops-values/reader.js';
import { liveStageSlotsPolicy, stageSlotsPolicyPath, stageSlotsSnapshotPath } from './live.js';
import { STAGES, type Stage } from './policy.js';

const MIN_MS = 60_000;
const TIMEOUT_WHY = /\b(?:timeout|etimedout|remote-run-timeout)\b|timed\s*out|past timeout|changed-tsc=124\b/iu;

export interface OrganTuneEntry {
  readonly organ: string;
  readonly stage: Stage;
  readonly key: string;
  readonly direction: 'up' | 'down';
  readonly prevValue: number;
  readonly newValue: number;
  readonly prevUntilMs: number | null;
  readonly changedAt: number;
  readonly untilMs: number;
  readonly measureAfterMs: number;
  readonly baselineWaitMin: number | null;
  readonly baselineLoadRatio: number | null;
  readonly baselineFailureRate: number | null;
  readonly baselineFinished: number | null;
}

export interface OrganObserved {
  readonly waitMin: number | null;
  readonly loadRatio: number | null;
  readonly failureRate: number | null;
  readonly at: number;
}

export interface OrganTuneState {
  readonly schema: 1;
  readonly active: Record<string, OrganTuneEntry>;
  readonly observed: Record<string, OrganObserved>;
}

export interface ReconcileOrganValuesOpts {
  readonly stateRoot?: string;
  readonly root?: string;
  readonly now?: number;
  readonly ttlMin?: number;
  readonly evalWindowMin?: number;
  readonly maxTimeoutShare?: number;
}

export const organTuneStatePath = (stateRoot = elanousStateRoot()): string =>
  join(stateRoot, 'loop-agents', 'guardian', 'organ-tune.json');

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return null;
  }
}

function readTuneState(stateRoot: string): OrganTuneState {
  const raw = readJson<Partial<OrganTuneState>>(organTuneStatePath(stateRoot));
  if (raw?.schema === 1 && raw.active && typeof raw.active === 'object' && !Array.isArray(raw.active)) {
    const observed = raw.observed && typeof raw.observed === 'object' && !Array.isArray(raw.observed) ? { ...raw.observed } : {};
    return { schema: 1, active: { ...raw.active }, observed };
  }
  return { schema: 1, active: {}, observed: {} };
}

function writeTuneState(stateRoot: string, state: OrganTuneState): void {
  const path = organTuneStatePath(stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(tmp, path);
}

interface SnapshotStageRow {
  readonly cap?: number;
  readonly waitP50Min?: number | null;
  readonly queueDepth?: number;
  readonly lane?: { readonly roomAll?: number };
}

interface DeskScaleLane {
  readonly lane?: string;
  readonly jobKind?: string;
  readonly hostRoom?: number;
  readonly queued?: number;
  readonly oldestAgeMin?: number;
}

function measureFailures(jobs: readonly Job[], jobKind: string, now: number, windowMin: number): { finished: number; failureRate: number | null } {
  const cutoff = now - windowMin * MIN_MS;
  let finished = 0;
  let failures = 0;
  let ended = 0;
  for (const j of jobs) {
    if (j.kind !== jobKind || !j.endedAt) continue;
    const endMs = Date.parse(j.endedAt);
    if (!Number.isFinite(endMs) || endMs <= cutoff || endMs > now) continue;
    if (j.status === 'lost' || (j.status === 'failed' && TIMEOUT_WHY.test(j.result?.why ?? ''))) {
      failures += 1;
      ended += 1;
      continue;
    }
    if (isInfraOutcome(j)) continue;
    ended += 1;
    if (j.status === 'done') finished += 1;
    else if (j.status === 'failed') failures += 1;
  }
  return { finished, failureRate: ended > 0 ? failures / ended : null };
}

async function revertOrganValue(
  entry: OrganTuneEntry,
  reason: string,
  opts: { root: string; stateRoot: string; now: number },
): Promise<boolean> {
  const resolved = resolveOpsValues(opts.stateRoot);
  const current = resolved.rows.find(r => r.key === entry.key) ?? null;
  if (!current || !rowLive(current, opts.now) || current.by !== entry.organ || current.value !== entry.newValue) {
    return true;
  }
  if (current.previous && rowLive(current.previous, opts.now)) {
    const out = await setOpsValue(
      {
        key: entry.key,
        value: current.previous.value,
        by: entry.organ,
        why: reason,
        ...(entry.prevUntilMs && entry.prevUntilMs > opts.now ? { untilMs: entry.prevUntilMs } : {}),
      },
      { root: opts.root, stateRoot: opts.stateRoot, now: new Date(opts.now) },
    );
    return out.ok;
  }
  const out = await unsetOpsValue(entry.key, entry.organ, reason, {
    root: opts.root,
    stateRoot: opts.stateRoot,
    now: new Date(opts.now),
  });
  return out.ok;
}

/**
 * Reconcile per-organ automatic slot/concurrency tuning:
 * - Raises an organ's own value while measured wait time falls (with host room and healthy load).
 * - Lowers an organ's own value when HQ load or failures rise.
 * - Restores the previous value when a change did not help.
 * - Never modifies money, secret, or permission values.
 */
export async function reconcileOrganValues(opts: ReconcileOrganValuesOpts = {}): Promise<string[]> {
  const stateRoot = opts.stateRoot ?? elanousStateRoot();
  const root = opts.root ?? repoRoot();
  const now = opts.now ?? Date.now();

  const desk = fileDeskStore(deskRoot(stateRoot));
  return desk.withLock('organ-tune', async () => {
    const actions: string[] = [];
    const { reg, error: regError } = loadOpsRegistry(opsRegistryPath(root));
    if (!reg) return [`organ-tune: could not read ops-values registry (${regError ?? 'unknown'})`];

    const policy = liveStageSlotsPolicy(opts.root ? stageSlotsPolicyPath(opts.root) : stageSlotsPolicyPath(), { stateRoot, now });
    const ttlMin = opts.ttlMin ?? policy.ceilingAuto?.ttlMin ?? 60;
    const evalWindowMin = opts.evalWindowMin ?? policy.ceilingAuto?.evalWindowMin ?? 20;
    const maxTimeoutShare = opts.maxTimeoutShare ?? policy.ceilingAuto?.maxTimeoutShare ?? 0.5;
    const maxPerCpu = liveHqLoadPolicy()?.maxPerCpu ?? 1;

    const pulse = readJson<{ at?: string; hqLoad?: HqLoadReceipt }>(join(stateRoot, 'loop-agents', 'guardian', 'last-pulse.json'));
    const pulseAt = typeof pulse?.at === 'string' ? Date.parse(pulse.at) : pulse?.hqLoad?.at;
    const pulseFresh = typeof pulseAt === 'number' && Number.isFinite(pulseAt) && pulseAt <= now + MIN_MS && now - pulseAt <= policy.snapshotMaxAgeMin * MIN_MS;
    const hq = pulseFresh ? pulse?.hqLoad : undefined;
    const loadRatio = hq && typeof hq.ratio === 'number' && Number.isFinite(hq.ratio) ? hq.ratio : null;
    const overloaded = (loadRatio !== null && loadRatio > maxPerCpu) || (typeof hq?.anywhereProcesses === 'number' && hq.anywhereProcesses > 0);

    const snapshot = readJson<{ at?: string; stages?: Partial<Record<Stage, SnapshotStageRow>> }>(stageSlotsSnapshotPath(stateRoot));
    const snapAt = typeof snapshot?.at === 'string' ? Date.parse(snapshot.at) : NaN;
    const snapFresh = Number.isFinite(snapAt) && snapAt <= now + MIN_MS && now - snapAt <= policy.snapshotMaxAgeMin * MIN_MS;

    const lastScale = readJson<{ at?: string; lanes?: DeskScaleLane[] }>(join(desk.root, 'last-scale.json'));
    const scaleAt = typeof lastScale?.at === 'string' ? Date.parse(lastScale.at) : NaN;
    const scaleFresh = Number.isFinite(scaleAt) && scaleAt <= now + MIN_MS && now - scaleAt <= policy.snapshotMaxAgeMin * MIN_MS;

    const kinds = loadJobKinds();
    const jobsReady = existsSync(join(desk.root, 'jobs'));
    const jobs = jobsReady ? desk.list() : [];

    const state = readTuneState(stateRoot);
    const revertedKeys = new Set<string>();
    const resolved = resolveOpsValues(stateRoot);
    if (resolved.unreadable) return ['organ-tune: could not read ops-values ledger'];

    const metricsForStage = (stage: Stage) => {
      const stagePolicy = policy.stages[stage];
      const snapRow = snapFresh ? snapshot?.stages?.[stage] : undefined;
      const jobKind = stagePolicy?.demand?.jobKind ?? null;
      const laneName = jobKind ? kinds.kinds.get(jobKind)?.lane : null;
      const laneRow = scaleFresh && Array.isArray(lastScale?.lanes)
        ? lastScale.lanes.find(l => l.jobKind === undefined && (l.lane === laneName || l.lane === stage))
        : undefined;
      const waitMin = typeof snapRow?.waitP50Min === 'number' && Number.isFinite(snapRow.waitP50Min)
        ? snapRow.waitP50Min
        : typeof laneRow?.oldestAgeMin === 'number' && Number.isFinite(laneRow.oldestAgeMin)
          ? laneRow.oldestAgeMin
          : null;
      const hostRoom = typeof laneRow?.hostRoom === 'number' && Number.isFinite(laneRow.hostRoom)
        ? laneRow.hostRoom
        : typeof snapRow?.lane?.roomAll === 'number' && Number.isFinite(snapRow.lane.roomAll)
          ? snapRow.lane.roomAll
          : 0;
      const jobMetrics = jobsReady && jobKind ? measureFailures(jobs, jobKind, now, evalWindowMin) : { finished: null as number | null, failureRate: null as number | null };
      return { stagePolicy, waitMin, hostRoom, finished: jobMetrics.finished, failureRate: jobMetrics.failureRate };
    };

    // 1. Evaluate active organ-tune changes for expiry or rollback when a change did not help.
    for (const [key, entry] of Object.entries(state.active)) {
      if (now >= entry.untilMs) {
        delete state.active[key];
        actions.push(`organ-tune ${entry.organ} ${key}: expired (${entry.newValue}→${entry.prevValue})`);
        continue;
      }
      const m = metricsForStage(entry.stage);
      let revertWhy: string | null = null;
      if (entry.direction === 'up') {
        if (overloaded) {
          revertWhy = `load exceeded threshold (${loadRatio ?? 'anywhereProcesses'}); restoring ${entry.prevValue}`;
        } else if (m.failureRate !== null && entry.baselineFailureRate !== null && m.failureRate > entry.baselineFailureRate) {
          revertWhy = `failure rate rose (${Math.round(entry.baselineFailureRate * 100)}%→${Math.round(m.failureRate * 100)}%); restoring ${entry.prevValue}`;
        } else if (now >= entry.measureAfterMs) {
          const waitImproved = m.waitMin !== null && entry.baselineWaitMin !== null && m.waitMin < entry.baselineWaitMin;
          const throughputImproved = m.finished !== null && entry.baselineFinished !== null && m.finished > entry.baselineFinished;
          if (!waitImproved && !throughputImproved) {
            revertWhy = `change did not improve wait or throughput; restoring ${entry.prevValue}`;
          }
        }
      } else if (now >= entry.measureAfterMs) {
        const loadImproved = loadRatio !== null && entry.baselineLoadRatio !== null && loadRatio < entry.baselineLoadRatio;
        const failureImproved = m.failureRate !== null && entry.baselineFailureRate !== null && m.failureRate < entry.baselineFailureRate;
        if (!loadImproved && !failureImproved) {
          revertWhy = `lowering did not reduce load or failures; restoring ${entry.prevValue}`;
        }
      }

      if (revertWhy) {
        const ok = await revertOrganValue(entry, revertWhy, { root, stateRoot, now });
        if (ok) {
          delete state.active[key];
          revertedKeys.add(key);
          actions.push(`organ-tune ${entry.organ} ${key}: reverted ${entry.newValue}→${entry.prevValue} (${revertWhy})`);
        }
      }
    }

    // 2. Per-organ tuning for each wired stage in the 0.4.26 roster.
    for (const stage of STAGES) {
      const m = metricsForStage(stage);
      if (!m.stagePolicy) continue;
      const key = `stage-slots.yaml#stages.${stage}.ceiling`;
      const rule = ruleFor(reg, key);
      if (!rule) continue;
      if (isProtectedOpsKey(rule) || isSecretOrPermissionKey(key)) {
        actions.push(`organ-tune ${key}: refused protected key`);
        continue;
      }
      const organ = (rule.owner ?? m.stagePolicy.demand?.scalerOwner ?? '').trim().toUpperCase();
      if (!organ) continue;

      const prevObs = state.observed[key];
      const currentVal = m.stagePolicy.ceiling;

      if (!state.active[key] && !revertedKeys.has(key)) {
        const loadRose = overloaded || (loadRatio !== null && prevObs?.loadRatio !== null && prevObs?.loadRatio !== undefined && loadRatio > prevObs.loadRatio && loadRatio > maxPerCpu * 0.8);
        const failuresRose = m.failureRate !== null && (m.failureRate >= maxTimeoutShare || (prevObs?.failureRate !== null && prevObs?.failureRate !== undefined && m.failureRate > prevObs.failureRate));
        const waitFell = m.waitMin !== null && prevObs?.waitMin !== null && prevObs?.waitMin !== undefined && m.waitMin < prevObs.waitMin;

        let nextVal: number | null = null;
        let direction: 'up' | 'down' | null = null;
        let why = '';

        if (loadRose || failuresRose) {
          const stepDown = Math.max(1, m.stagePolicy.stepDown ?? 1);
          const floor = Math.max(1, rule.min ?? m.stagePolicy.floor);
          const candidate = Math.max(floor, currentVal - stepDown);
          if (candidate < currentVal) {
            nextVal = candidate;
            direction = 'down';
            why = failuresRose
              ? `${organ} lowered ${key} ${currentVal}→${candidate} (failures rose)`
              : `${organ} lowered ${key} ${currentVal}→${candidate} (load rose)`;
          }
        } else if (waitFell && m.hostRoom > 0 && !overloaded) {
          const stepUp = Math.max(1, m.stagePolicy.stepUp ?? 1);
          const candidate = rule.max !== undefined ? Math.min(rule.max, currentVal + stepUp) : currentVal + stepUp;
          if (candidate > currentVal) {
            nextVal = candidate;
            direction = 'up';
            why = `${organ} raised ${key} ${currentVal}→${candidate} (wait fell ${prevObs!.waitMin}→${m.waitMin}m)`;
          }
        }

        if (nextVal !== null && direction !== null) {
          invalidateOpsValues();
          const fresh = resolveOpsValues(stateRoot);
          if (fresh.unreadable) {
            actions.push(`organ-tune ${key}: could not read ops-values ledger`);
            continue;
          }
          const currentRow = fresh.rows.find(r => r.key === key) ?? null;
          let existingRow = currentRow;
          while (existingRow && !rowLive(existingRow, now)) existingRow = existingRow.previous ?? null;
          if (existingRow && ['OP', 'DIRECTOR', 'CEO'].includes(existingRow.by.trim().toUpperCase())) {
            const line = `organ-tune ${organ} ${key}: would have changed ${currentVal}→${nextVal}; ${existingRow.by} value remains in force`;
            const observations = join(stateRoot, 'loop-agents', 'guardian', 'organ-tune-observations.jsonl');
            mkdirSync(dirname(observations), { recursive: true });
            appendFileSync(observations, `${JSON.stringify({ at: new Date(now).toISOString(), line })}\n`);
            actions.push(line);
            continue;
          }
          const prevUntilMs = existingRow?.until ? Date.parse(existingRow.until) : null;
          const untilMs = now + ttlMin * MIN_MS;
          const out = await setOpsValue(
            { key, value: nextVal, by: organ, why, untilMs, restorePrevious: true },
            { root, stateRoot, now: new Date(now), expectedKeyRev: currentRow?.rev ?? 0 },
          );
          if (out.ok) {
            state.active[key] = {
              organ,
              stage,
              key,
              direction,
              prevValue: currentVal,
              newValue: nextVal,
              prevUntilMs: prevUntilMs && Number.isFinite(prevUntilMs) ? prevUntilMs : null,
              changedAt: now,
              untilMs,
              measureAfterMs: now + evalWindowMin * MIN_MS,
              baselineWaitMin: m.waitMin,
              baselineLoadRatio: loadRatio,
              baselineFailureRate: m.failureRate,
              baselineFinished: m.finished,
            };
            actions.push(`organ-tune ${organ} ${key}: ${direction === 'up' ? 'raised' : 'lowered'} ${currentVal}→${nextVal}`);
          }
        }
      }

      if (m.waitMin !== null || loadRatio !== null || m.failureRate !== null) {
        state.observed[key] = {
          waitMin: m.waitMin,
          loadRatio,
          failureRate: m.failureRate,
          at: now,
        };
      }
    }

    writeTuneState(stateRoot, state);
    return actions;
  });
}
