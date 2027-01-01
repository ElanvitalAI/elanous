import { brainKey, type BrainSpread } from './account-pin.js';
import type { FleetConductorPolicy } from './index.js';
import type { BatchRow, GoalRow } from './graph-nodes.js';

// FAILED-GOAL-NEXT-BRAIN: when a goal fails on the brain side (no answer, no commit, or limit), record that brain on
// the goal and avoid it on the next batch while another brain is available; server/host faults never mark the brain.

const BRAIN_FAILURE_CLASSES = new Set([
  'brain-call-failed',
  'brain-supply-none',
  'brain-auth-refused',
  'brain-quota-exhausted',
  'brain-turn-failed',
  'brain-relay-saturated',
  'wallclock',
  'goal-timeout',
  'relay-no-tool',
  'relay-max-turns',
  'relay-no-progress',
  'relay-no-answer',
  'relay-nothing-to-ship',
  'no-commit',
  'no-diff',
  'done-without-artifact',
  'tool-budget',
  'tool-budget-no-change',
  'aborted',
  'graph-error',
  'parked',
]);

const UNCLASSIFIED_BRAIN_RE = /\bCAPSULE_NO_CHANGE\b|no[- ]?(?:change|commit|diff|answer|tool)|nothing to ship|without[^.\n]*commit|max[- ]?turns|timeout|limit|quota|rate[- ]?limit|429|saturated/i;

/** True when a classified autopsy failure is on the brain side (no answer, no commit, or limit), never a server/host fault. */
export function isBrainFailure(cls: string, summary: string, policy: FleetConductorPolicy): boolean {
  const rule = policy.autopsy.classes.find(c => c.cls === cls);
  if (rule?.outcome === 'preflight' || rule?.outcome === 'worktree') return false;
  if (rule?.outcome === 'brain' || rule?.outcome === 'timeout') return true;
  if (BRAIN_FAILURE_CLASSES.has(cls)) return true;
  if (cls === 'unclassified') {
    if (summary === 'batch finished without an envelope for this goal') return false;
    return UNCLASSIFIED_BRAIN_RE.test(summary);
  }
  return false;
}

/** Extract the brain key (`payer` or `payer:account`) that actually ran for a batch, or null if unknown. */
export function batchBrainKey(
  batch: Pick<BatchRow, 'brain' | 'account' | 'brainRan' | 'versionBrain' | 'executionPath'> | undefined,
  agentPayer?: (agent: string) => string | null,
): string | null {
  if (!batch) return null;
  if (batch.executionPath === 'mission' && batch.brainRan && batch.brainRan !== batch.brain?.route) {
    const payer = agentPayer?.(batch.brainRan) ?? batch.brainRan;
    return brainKey(payer, null);
  }
  if (batch.brain?.payer) return brainKey(batch.brain.payer, batch.brain.account ?? batch.account);
  if (batch.versionBrain) return batch.versionBrain;
  if (batch.brainRan) return brainKey(agentPayer?.(batch.brainRan) ?? batch.brainRan, batch.account);
  return null;
}

/** Record the batch's brain on `g.triedBrains` when the failure is on the brain side; returns the recorded key or null. */
export function recordFailedGoalBrain(
  g: Pick<GoalRow, 'summary' | 'triedBrains' | 'failedBrain'>,
  batch: Pick<BatchRow, 'brain' | 'account' | 'brainRan' | 'versionBrain' | 'executionPath'> | undefined,
  cls: string,
  policy: FleetConductorPolicy,
  agentPayer?: (agent: string) => string | null,
): string | null {
  if (!isBrainFailure(cls, g.summary ?? '', policy)) return null;
  const key = g.failedBrain === null ? null : g.failedBrain ? brainKey(g.failedBrain.payer, g.failedBrain.account) : batchBrainKey(batch, agentPayer);
  if (!key) return null;
  g.triedBrains = [...new Set([...(g.triedBrains ?? []), key])];
  return key;
}

/** Pick a mission brain avoiding `failedOn` and `g.triedBrains` when another brain is available; fall back without waiting. */
export function pickMissionBrain<T extends object>(
  g: Pick<GoalRow, 'triedBrains'>,
  failedOn: readonly string[],
  ask: (avoid?: readonly string[]) => T | { readonly wait: string },
): T | { readonly wait: string } {
  const tried = g.triedBrains ?? [];
  const avoid = [...new Set([...failedOn, ...tried])];
  if (avoid.length) {
    const other = ask(avoid);
    if (!('wait' in other)) return other;
    if (failedOn.length && tried.length) {
      const trialOnly = ask(failedOn);
      if (!('wait' in trialOnly)) return trialOnly;
    }
  }
  return ask(undefined);
}

/** Merge `triedBrains` from goals in a capsule batch into `spread.busy` so another brain is tried first without waiting. */
export function mergeCapsuleSpread(
  spread: BrainSpread | undefined,
  goals: readonly Pick<GoalRow, 'triedBrains'>[],
): BrainSpread | undefined {
  const tried = [...new Set(goals.flatMap(g => g.triedBrains ?? []))];
  if (!tried.length) return spread;
  return {
    busy: [...new Set([...(spread?.busy ?? []), ...tried])],
    full: spread?.full ?? [],
  };
}

/** Preserve the child receipt while giving autopsy the observed empty-branch cause. */
export function emptyShipSummary(summary: string | undefined, detail: string): string {
  return `repair: no commit reached · ${detail} · ${summary ?? ''}`.slice(0, 600);
}
