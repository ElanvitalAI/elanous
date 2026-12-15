import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { acquireLockSync } from '../storage/file-lock.js';

export type ResAlertPriority = 'P0' | 'P1' | 'P2';

export interface ResLoopAlertBatchPolicy {
  schema: number;
  batchWindowMs: number;
  emitFirstOccurrenceImmediately: boolean;
  p0ImmediateBypass: boolean;
  maxBufferedSamplesPerKey: number;
  msPerMinute: number;
}

export interface ResLoopRedAlertInput {
  loopId: string;
  alertKey: string;
  priority?: ResAlertPriority;
  summary: string;
  ref?: string | null;
  atMs: number;
}

export interface ResBufferedAlertBucket {
  loopId: string;
  alertKey: string;
  priority: ResAlertPriority;
  windowStartedAtMs: number;
  firstAtMs: number;
  lastAtMs: number;
  suppressedCount: number;
  latestSummary: string;
  refs: string[];
}

export interface ResAlertBatchState {
  schema: number;
  buckets: Record<string, ResBufferedAlertBucket>;
}

export interface ResAlertIngestDecision {
  action: 'emit_immediate' | 'buffered_repeat';
  reason: 'first_occurrence' | 'p0_bypass' | 'within_batch_window';
  bucketKey: string;
  suppressedCount: number;
  nextState: ResAlertBatchState;
}

export interface ResFlushedAlertBatchItem {
  loopId: string;
  alertKey: string;
  priority: ResAlertPriority;
  windowStartedAtMs: number;
  flushedAtMs: number;
  suppressedCount: number;
  latestSummary: string;
  refs: string[];
}

export interface ResFlushedAlertDigest {
  flushedAtMs: number;
  windowMinutes: number;
  items: ResFlushedAlertBatchItem[];
  totalSuppressedRepeats: number;
  markdown: string;
  canonicalDigest: string;
  nextState: ResAlertBatchState;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/res-loop-alert-batch.yaml',
);

export function loadResLoopAlertBatchPolicy(
  policyPath = DEFAULT_POLICY_PATH,
): ResLoopAlertBatchPolicy & { healLoopStatePath?: string } {
  const raw = readFileSync(policyPath, 'utf8');
  const parsed = parseYaml(raw) as (Partial<ResLoopAlertBatchPolicy> & { healLoopStatePath?: string }) | null;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`Invalid res-loop-alert-batch policy at ${policyPath}`);
  }
  if (
    typeof parsed.schema !== 'number' ||
    typeof parsed.batchWindowMs !== 'number' ||
    typeof parsed.emitFirstOccurrenceImmediately !== 'boolean' ||
    typeof parsed.p0ImmediateBypass !== 'boolean' ||
    typeof parsed.maxBufferedSamplesPerKey !== 'number' ||
    typeof parsed.msPerMinute !== 'number'
  ) {
    throw new Error(`Malformed res-loop-alert-batch policy at ${policyPath}`);
  }
  return parsed as ResLoopAlertBatchPolicy & { healLoopStatePath?: string };
}

export function createEmptyResAlertBatchState(
  policy = loadResLoopAlertBatchPolicy(),
): ResAlertBatchState {
  return { schema: policy.schema, buckets: {} };
}

export function loadResAlertBatchState(
  statePath: string,
  policy = loadResLoopAlertBatchPolicy(),
): ResAlertBatchState {
  if (!existsSync(statePath)) return createEmptyResAlertBatchState(policy);
  const raw = readFileSync(statePath, 'utf8').trim();
  if (!raw) return createEmptyResAlertBatchState(policy);
  return JSON.parse(raw) as ResAlertBatchState;
}

export function saveResAlertBatchState(statePath: string, state: ResAlertBatchState): void {
  mkdirSync(dirname(statePath), { recursive: true });
  writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

type HealLoopAlertBatchState = ResAlertBatchState & { expiredRepeats?: ResFlushedAlertBatchItem[] };

function saveHealLoopAlertBatchState(statePath: string, state: HealLoopAlertBatchState): void {
  const temporary = `${statePath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(temporary, statePath);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** Count repeats against the first delivered alert. A failed send leaves the window open for retry. */
export function batchHealLoopAlert(
  root: string,
  alert: Omit<ResLoopRedAlertInput, 'atMs'>,
  send: () => void,
): ResAlertIngestDecision {
  const policy = loadResLoopAlertBatchPolicy();
  if (typeof policy.healLoopStatePath !== 'string' || !policy.healLoopStatePath || policy.batchWindowMs <= 0) {
    throw new Error('Invalid heal-loop alert batch policy');
  }
  const path = resolve(root, policy.healLoopStatePath);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const release = acquireLockSync(`${path}.lock`, { breakDeadHolder: true });
  try {
    const state: HealLoopAlertBatchState = loadResAlertBatchState(path, policy);
    const atMs = Date.now();
    const expired = flushExpiredResAlertBatches(state, atMs, { policy });
    const decision = ingestResLoopRedAlert(expired.nextState, { ...alert, atMs }, {
      policy: { ...policy, emitFirstOccurrenceImmediately: true },
    });
    if (decision.action === 'emit_immediate') {
      send();
      const bucket = decision.nextState.buckets[decision.bucketKey];
      if (bucket) bucket.windowStartedAtMs = Date.now();
    }
    saveHealLoopAlertBatchState(path, {
      ...decision.nextState,
      expiredRepeats: [...(state.expiredRepeats ?? []), ...expired.items],
    });
    return decision;
  } finally {
    release();
  }
}

function makeBucketKey(loopId: string, alertKey: string): string {
  return `${loopId.trim()}::${alertKey.trim()}`;
}

export function ingestResLoopRedAlert(
  state: ResAlertBatchState,
  alert: ResLoopRedAlertInput,
  options?: { policy?: ResLoopAlertBatchPolicy },
): ResAlertIngestDecision {
  const policy = options?.policy ?? loadResLoopAlertBatchPolicy();
  const loopId = alert.loopId.trim();
  const alertKey = alert.alertKey.trim();
  if (!loopId || !alertKey) {
    throw new Error('loopId and alertKey must be non-empty');
  }
  const priority: ResAlertPriority = alert.priority ?? 'P1';
  const bucketKey = makeBucketKey(loopId, alertKey);
  const existing = state.buckets[bucketKey];

  const nextBuckets = { ...state.buckets };

  if (policy.p0ImmediateBypass && priority === 'P0') {
    delete nextBuckets[bucketKey];
    return {
      action: 'emit_immediate',
      reason: 'p0_bypass',
      bucketKey,
      suppressedCount: existing?.suppressedCount ?? 0,
      nextState: { schema: state.schema, buckets: nextBuckets },
    };
  }

  if (!existing && policy.emitFirstOccurrenceImmediately) {
    nextBuckets[bucketKey] = {
      loopId,
      alertKey,
      priority,
      windowStartedAtMs: alert.atMs,
      firstAtMs: alert.atMs,
      lastAtMs: alert.atMs,
      suppressedCount: 0,
      latestSummary: alert.summary.trim(),
      refs: alert.ref ? [alert.ref.trim()] : [],
    };
    return {
      action: 'emit_immediate',
      reason: 'first_occurrence',
      bucketKey,
      suppressedCount: 0,
      nextState: { schema: state.schema, buckets: nextBuckets },
    };
  }

  const base: ResBufferedAlertBucket = existing ?? {
    loopId,
    alertKey,
    priority,
    windowStartedAtMs: alert.atMs,
    firstAtMs: alert.atMs,
    lastAtMs: alert.atMs,
    suppressedCount: 0,
    latestSummary: alert.summary.trim(),
    refs: [],
  };

  const nextRefs = [...base.refs];
  const refTrimmed = alert.ref?.trim();
  if (refTrimmed && !nextRefs.includes(refTrimmed) && nextRefs.length < policy.maxBufferedSamplesPerKey) {
    nextRefs.push(refTrimmed);
  }

  const updated: ResBufferedAlertBucket = {
    ...base,
    priority: priority === 'P1' || base.priority === 'P1' ? 'P1' : priority,
    lastAtMs: Math.max(base.lastAtMs, alert.atMs),
    suppressedCount: base.suppressedCount + 1,
    latestSummary: alert.summary.trim(),
    refs: nextRefs,
  };
  nextBuckets[bucketKey] = updated;

  return {
    action: 'buffered_repeat',
    reason: 'within_batch_window',
    bucketKey,
    suppressedCount: updated.suppressedCount,
    nextState: { schema: state.schema, buckets: nextBuckets },
  };
}

export function resolveResLoopAlert(
  state: ResAlertBatchState,
  loopId: string,
  alertKey: string,
): { resolved: boolean; hadSuppressedRepeats: number; nextState: ResAlertBatchState } {
  const bucketKey = makeBucketKey(loopId, alertKey);
  const existing = state.buckets[bucketKey];
  if (!existing) {
    return { resolved: false, hadSuppressedRepeats: 0, nextState: state };
  }
  const nextBuckets = { ...state.buckets };
  delete nextBuckets[bucketKey];
  return {
    resolved: true,
    hadSuppressedRepeats: existing.suppressedCount,
    nextState: { schema: state.schema, buckets: nextBuckets },
  };
}

/**
 * Flushes all buckets whose 30-minute batch window has elapsed.
 * Buckets with 0 suppressed repeats simply expire silently; buckets with >= 1 suppressed repeat
 * are emitted together as ONE consolidated 30-minute digest.
 */
export function flushExpiredResAlertBatches(
  state: ResAlertBatchState,
  nowMs: number,
  options?: { policy?: ResLoopAlertBatchPolicy },
): ResFlushedAlertDigest {
  const policy = options?.policy ?? loadResLoopAlertBatchPolicy();
  const nextBuckets: Record<string, ResBufferedAlertBucket> = {};
  const items: ResFlushedAlertBatchItem[] = [];

  for (const key of Object.keys(state.buckets).sort((a, b) => a.localeCompare(b))) {
    const bucket = state.buckets[key]!;
    if (nowMs - bucket.windowStartedAtMs < policy.batchWindowMs) {
      nextBuckets[key] = bucket;
      continue;
    }
    if (bucket.suppressedCount > 0) {
      items.push({
        loopId: bucket.loopId,
        alertKey: bucket.alertKey,
        priority: bucket.priority,
        windowStartedAtMs: bucket.windowStartedAtMs,
        flushedAtMs: nowMs,
        suppressedCount: bucket.suppressedCount,
        latestSummary: bucket.latestSummary,
        refs: bucket.refs,
      });
    }
  }

  const totalSuppressedRepeats = items.reduce((sum, item) => sum + item.suppressedCount, 0);
  const windowMinutes = Math.round(policy.batchWindowMs / policy.msPerMinute);

  const lines: string[] = [];
  if (items.length > 0) {
    lines.push(
      `### RES Loop Alert Batch (${windowMinutes}m digest · keys=${items.length} · suppressed_repeats=${totalSuppressedRepeats})`,
    );
    for (const item of items) {
      const refsText = item.refs.length > 0 ? ` refs=[${item.refs.join(',')}]` : '';
      lines.push(
        `- [${item.priority}] ${item.loopId}/${item.alertKey}: ×${item.suppressedCount} repeated — ${item.latestSummary}${refsText}`,
      );
    }
  }
  const markdown = lines.join('\n');

  const canonicalDigest = createHash('sha256')
    .update(JSON.stringify({ flushedAtMs: nowMs, items }))
    .digest('hex');

  return {
    flushedAtMs: nowMs,
    windowMinutes,
    items,
    totalSuppressedRepeats,
    markdown,
    canonicalDigest,
    nextState: { schema: state.schema, buckets: nextBuckets },
  };
}
