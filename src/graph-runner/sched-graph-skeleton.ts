// SCHED-GRAPH-SKELETON (0.4.7 P2 · TC):
// Standard 6-stage scheduled graph skeleton executor:
//   phase-guard -> preconditions -> run -> verify-effect -> record -> next
// - Denied phase -> `skipped` receipt
// - Unmet preconditions -> `hold` receipt
// - Zero effect -> retry up to `policy.zeroEffectRetryMax` (1) -> HITL + `effect-anomaly` receipt
// - `policy.effectAnomalyCardDays` (3) consecutive anomaly days -> raises operator anomaly card.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { appendReceiptRow } from '../kit/receipt/index.js';

export interface SchedGraphSkeletonPolicy {
  readonly version: number;
  readonly skeletonNodes: readonly string[];
  readonly defaultDenyPhases: readonly string[];
  readonly zeroEffectRetryMax: number;
  readonly effectAnomalyCardDays: number;
}

export type SkeletonBranch = 'ok' | 'skipped' | 'hold' | 'effect-anomaly';

export interface SchedGraphSkeletonOutcome {
  readonly graphId: string;
  readonly runId: string;
  readonly branch: SkeletonBranch;
  readonly path: readonly string[];
  readonly phase: string;
  readonly attempts: number;
  readonly retries: number;
  readonly effectCount: number;
  readonly hitlRaised: boolean;
  readonly consecutiveAnomalyDays: number;
  readonly cardRaised: boolean;
  readonly reason?: string;
  readonly receiptLedgerPath?: string;
}

interface AnomalyTrackerState {
  readonly days: string[];
}

const MODULE_REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export function defaultSchedGraphSkeletonPolicyPath(repoRoot = MODULE_REPO_ROOT): string {
  return join(resolve(repoRoot), 'graphs', 'policies', 'sched-graph-skeleton.yaml');
}

export function defaultSchedGraphSkeletonTemplatePath(repoRoot = MODULE_REPO_ROOT): string {
  return join(resolve(repoRoot), 'graphs', 'templates', 'sched-graph-skeleton.yaml');
}

export function loadSchedGraphSkeletonPolicy(
  policyPath = defaultSchedGraphSkeletonPolicyPath(),
): SchedGraphSkeletonPolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Record<string, unknown>;
  const skeletonNodes = Array.isArray(raw.skeleton_nodes) ? raw.skeleton_nodes.map(String) : [];
  const defaultDenyPhases = Array.isArray(raw.default_deny_phases) ? raw.default_deny_phases.map(String) : [];
  const zeroEffectRetryMax = Number(raw.zero_effect_retry_max);
  const effectAnomalyCardDays = Number(raw.effect_anomaly_card_days);
  if (!Number.isSafeInteger(zeroEffectRetryMax) || zeroEffectRetryMax < 0) { // 출처: graphs/policies/sched-graph-skeleton.yaml
    throw new Error('sched-graph-skeleton policy invalid zero_effect_retry_max');
  }
  if (!Number.isSafeInteger(effectAnomalyCardDays) || effectAnomalyCardDays < 1) { // 출처: graphs/policies/sched-graph-skeleton.yaml
    throw new Error('sched-graph-skeleton policy invalid effect_anomaly_card_days');
  }
  return {
    version: Number(raw.version ?? 1),
    skeletonNodes,
    defaultDenyPhases,
    zeroEffectRetryMax,
    effectAnomalyCardDays,
  };
}

function anomalyStatePath(stateRoot: string, graphId: string): string {
  const safe = graphId.replace(/[^A-Za-z0-9._-]+/g, '_');
  return join(stateRoot, 'sched-skeleton', `${safe}-anomalies.json`);
}

function readAnomalyDays(stateRoot: string, graphId: string): string[] {
  const p = anomalyStatePath(stateRoot, graphId);
  if (!existsSync(p)) return [];
  try {
    const parsed = JSON.parse(readFileSync(p, 'utf8')) as AnomalyTrackerState;
    return Array.isArray(parsed.days) ? parsed.days.filter((d): d is string => typeof d === 'string') : [];
  } catch {
    return [];
  }
}

function writeAnomalyDays(stateRoot: string, graphId: string, days: readonly string[]): void {
  const p = anomalyStatePath(stateRoot, graphId);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify({ days: [...days] }, null, 2) + '\n', 'utf8');
}

function countTrailingConsecutiveDays(days: readonly string[]): number {
  const unique = [...new Set(days)].sort();
  if (unique.length === 0) return 0;
  let streak = 1;
  for (let i = unique.length - 1; i > 0; i -= 1) {
    const cur = Date.parse(`${unique[i]!}T00:00:00.000Z`);
    const prev = Date.parse(`${unique[i - 1]!}T00:00:00.000Z`);
    if (Number.isFinite(cur) && Number.isFinite(prev) && cur - prev === 86_400_000) {
      streak += 1;
    } else {
      break;
    }
  }
  return streak;
}

/** Run the canonical 6-stage scheduled graph skeleton and record a durable receipt for every terminal branch. */
export async function runScheduledGraphSkeleton(input: {
  readonly graphId: string;
  readonly runId: string;
  readonly stateRoot: string;
  readonly policy?: SchedGraphSkeletonPolicy;
  readonly phase: string;
  readonly denyPhases?: readonly string[];
  readonly checkPreconditions: () => Promise<{ readonly met: boolean; readonly reason?: string }> | { readonly met: boolean; readonly reason?: string };
  readonly executeRun: (attempt: number) => Promise<{ readonly effectCount: number; readonly detail?: string }> | { readonly effectCount: number; readonly detail?: string };
  readonly onRecord?: (summary: { readonly effectCount: number; readonly attempts: number }) => Promise<void> | void;
  readonly onHitl?: (detail: { readonly graphId: string; readonly runId: string; readonly attempts: number }) => Promise<void> | void;
  readonly onRaiseAnomalyCard?: (detail: { readonly graphId: string; readonly consecutiveDays: number }) => Promise<void> | void;
  readonly receiptLedgerPath?: string;
  readonly now?: () => Date;
}): Promise<SchedGraphSkeletonOutcome> {
  const policy = input.policy ?? loadSchedGraphSkeletonPolicy();
  const denySet = new Set(input.denyPhases ?? policy.defaultDenyPhases);
  const now = input.now ?? (() => new Date());
  const nowDate = now();
  const dayKey = nowDate.toISOString().slice(0, 10);
  const receiptPath = input.receiptLedgerPath ?? join(input.stateRoot, 'sched-skeleton', 'receipts.jsonl');
  const path: string[] = ['phase-guard'];

  const finish = (outcome: SchedGraphSkeletonOutcome): SchedGraphSkeletonOutcome => {
    appendReceiptRow(receiptPath, {
      at: nowDate.toISOString(),
      kind: 'sched-graph-skeleton',
      ...outcome,
    });
    return outcome;
  };

  // Stage 1: phase-guard
  if (denySet.has(input.phase)) {
    path.push('next');
    return finish({
      graphId: input.graphId,
      runId: input.runId,
      branch: 'skipped',
      path,
      phase: input.phase,
      attempts: 0,
      retries: 0,
      effectCount: 0,
      hitlRaised: false,
      consecutiveAnomalyDays: countTrailingConsecutiveDays(readAnomalyDays(input.stateRoot, input.graphId)),
      cardRaised: false,
      reason: `phase '${input.phase}' denied by phase-guard`,
      receiptLedgerPath: receiptPath,
    });
  }

  // Stage 2: preconditions
  path.push('preconditions');
  const pre = await input.checkPreconditions();
  if (!pre.met) {
    path.push('next');
    return finish({
      graphId: input.graphId,
      runId: input.runId,
      branch: 'hold',
      path,
      phase: input.phase,
      attempts: 0,
      retries: 0,
      effectCount: 0,
      hitlRaised: false,
      consecutiveAnomalyDays: countTrailingConsecutiveDays(readAnomalyDays(input.stateRoot, input.graphId)),
      cardRaised: false,
      reason: pre.reason ?? 'preconditions not met',
      receiptLedgerPath: receiptPath,
    });
  }

  // Stage 3 & 4: run -> verify-effect (zero effect -> retry up to policy.zeroEffectRetryMax -> HITL)
  let attempts = 0;
  let effectCount = 0;
  const totalAllowedAttempts = 1 + policy.zeroEffectRetryMax;
  while (attempts < totalAllowedAttempts) {
    attempts += 1;
    path.push('run', 'verify-effect');
    const runOut = await input.executeRun(attempts);
    effectCount = Number.isFinite(runOut.effectCount) ? Math.max(0, runOut.effectCount) : 0;
    if (effectCount > 0) break;
  }

  if (effectCount > 0) {
    // Stage 5 & 6: record -> next (clears anomaly streak)
    path.push('record', 'next');
    writeAnomalyDays(input.stateRoot, input.graphId, []);
    if (input.onRecord) await input.onRecord({ effectCount, attempts });
    return finish({
      graphId: input.graphId,
      runId: input.runId,
      branch: 'ok',
      path,
      phase: input.phase,
      attempts,
      retries: attempts - 1,
      effectCount,
      hitlRaised: false,
      consecutiveAnomalyDays: 0,
      cardRaised: false,
      receiptLedgerPath: receiptPath,
    });
  }

  // Persistent zero effect after retry -> HITL + track consecutive anomaly days -> card at threshold
  path.push('hitl', 'next');
  if (input.onHitl) await input.onHitl({ graphId: input.graphId, runId: input.runId, attempts });
  const days = [...new Set([...readAnomalyDays(input.stateRoot, input.graphId), dayKey])].sort();
  writeAnomalyDays(input.stateRoot, input.graphId, days);
  const consecutiveAnomalyDays = countTrailingConsecutiveDays(days);
  const cardRaised = consecutiveAnomalyDays >= policy.effectAnomalyCardDays;
  if (cardRaised && input.onRaiseAnomalyCard) {
    await input.onRaiseAnomalyCard({ graphId: input.graphId, consecutiveDays: consecutiveAnomalyDays });
  }

  return finish({
    graphId: input.graphId,
    runId: input.runId,
    branch: 'effect-anomaly',
    path,
    phase: input.phase,
    attempts,
    retries: attempts - 1,
    effectCount: 0,
    hitlRaised: true,
    consecutiveAnomalyDays,
    cardRaised,
    reason: `zero effect after ${attempts} attempt(s); escalated to HITL`,
    receiptLedgerPath: receiptPath,
  });
}
