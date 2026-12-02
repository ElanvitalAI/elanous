import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { Stage, StageExit, StageInput, StageOutput } from './envelope.js';

export interface GoalAuthorStagePolicy {
  readonly version: number;
  readonly maxAttempts: number;
}

export interface AuthorStageAsk {
  readonly askText: string;
  readonly attempt?: number;
  readonly machineSuggestedTargetPaths?: readonly string[];
  readonly forceRequested?: boolean;
}

export type AuthorAttemptOutcome<D = unknown> =
  | { readonly kind: 'authored'; readonly goalFile: string; readonly decision: D; readonly grounded: boolean }
  | { readonly kind: 'stopped-by-timebox'; readonly goalFile: string };

export interface AuthorStageResult<D = unknown> {
  readonly stage: 'author';
  readonly attempt: number;
  readonly grounded: boolean;
  readonly goalFile: string;
  readonly decision: D | null;
  readonly timeboxStopped: boolean;
  readonly reason: string;
}

export interface AuthorStageDeps<D = unknown> {
  readonly maxAttempts?: number;
  readonly policy?: GoalAuthorStagePolicy;
  readonly runAttempt?: (ask: AuthorStageAsk) => Promise<AuthorAttemptOutcome<D>>;
}

export interface AuthorPreflightClassification {
  readonly exit: StageExit;
  readonly outcome: string;
  readonly reason: string;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../../graphs/policies/goal-author-stage.yaml',
);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Validate parsed declarative `goal-author-stage.yaml` policy bounds. */
export function parseGoalAuthorStagePolicy(raw: unknown): GoalAuthorStagePolicy {
  const doc = asRecord(raw);
  if (
    !doc
    || typeof doc.version !== 'number'
    || !Number.isInteger(doc.version)
    || doc.version <= 0
    || typeof doc.max_attempts !== 'number'
    || !Number.isInteger(doc.max_attempts)
    || doc.max_attempts <= 0
  ) {
    throw new Error('goal-author-stage policy invalid');
  }
  return Object.freeze({
    version: doc.version,
    maxAttempts: doc.max_attempts,
  });
}

let cachedPolicy: GoalAuthorStagePolicy | undefined;

/** Load the cached declarative YAML policy for GOAL-AUTHOR-STAGE. */
export function loadGoalAuthorStagePolicy(
  policyPath: string = DEFAULT_POLICY_PATH,
): GoalAuthorStagePolicy {
  if (policyPath === DEFAULT_POLICY_PATH && cachedPolicy) return cachedPolicy;
  const parsed = parseGoalAuthorStagePolicy(parseYaml(readFileSync(policyPath, 'utf8')));
  if (policyPath === DEFAULT_POLICY_PATH) cachedPolicy = parsed;
  return parsed;
}

/** Whether preflight blockers indicate missing target paths (`no-target-paths`) only. */
export function isAuthorDecisionGrounded(
  blockers: readonly { readonly kind: string }[],
  forceRequested: boolean,
  shouldLaunch: boolean,
): boolean {
  if (forceRequested || shouldLaunch) return true;
  if (blockers.length === 0) return true;
  return !blockers.every((blocker) => blocker.kind === 'no-target-paths');
}

/**
 * Classify one author+preflight attempt into the 4-exit Stage contract:
 * - `{ grounded: false, attempt: 1 }` -> `rework`
 * - `{ grounded: false, attempt: 2 }` -> `needs-human`
 * - `grounded: true` -> `done`
 */
export function classifyAuthorPreflightAttempt(input: {
  readonly grounded: boolean;
  readonly attempt: number;
  readonly maxAttempts?: number;
  readonly timeboxStopped?: boolean;
}): AuthorPreflightClassification {
  const maxAttempts = input.maxAttempts ?? loadGoalAuthorStagePolicy().maxAttempts;
  if (input.timeboxStopped) {
    return {
      exit: 'needs-human',
      outcome: 'not-grounded',
      reason: 'authoring stopped by grounding timebox',
    };
  }
  if (!input.grounded) {
    if (input.attempt < maxAttempts) {
      return {
        exit: 'rework',
        outcome: 'rework',
        reason: 'authoring ungrounded (no target paths); retry permitted',
      };
    }
    return {
      exit: 'needs-human',
      outcome: 'needs-human',
      reason: 'authoring ungrounded after retry budget exhausted',
    };
  }
  return {
    exit: 'done',
    outcome: 'done',
    reason: 'authoring grounded',
  };
}

/** W1 1a author stage: wraps `authorAndPreflight` into Stage<AuthorStageAsk, AuthorStageResult<D>>. */
export async function runAuthorStage<D = unknown>(
  input: StageInput<AuthorStageAsk>,
  deps: AuthorStageDeps<D> = {},
): Promise<StageOutput<AuthorStageResult<D>>> {
  const policy = deps.policy ?? loadGoalAuthorStagePolicy();
  const runId = input.context?.identity?.runId ?? 'unknown-run';
  const askText = typeof input.ask?.askText === 'string' ? input.ask.askText.trim() : '';
  const attempt = typeof input.ask?.attempt === 'number' && Number.isInteger(input.ask.attempt) && input.ask.attempt > 0
    ? input.ask.attempt
    : 1;
  const maxAttempts = typeof deps.maxAttempts === 'number' && Number.isInteger(deps.maxAttempts) && deps.maxAttempts > 0
    ? deps.maxAttempts
    : policy.maxAttempts;

  if (!askText) {
    return {
      exit: 'failed',
      outcome: 'invalid-ask',
      result: {
        stage: 'author',
        attempt,
        grounded: false,
        goalFile: '',
        decision: null,
        timeboxStopped: false,
        reason: 'askText is empty',
      },
      evidence: { stage: 'author', runId, executed: false, attempt, reason: 'empty-ask' },
      patch: [],
    };
  }

  if (!deps.runAttempt) {
    return {
      exit: 'failed',
      outcome: 'missing-runner',
      result: {
        stage: 'author',
        attempt,
        grounded: false,
        goalFile: '',
        decision: null,
        timeboxStopped: false,
        reason: 'runAttempt dependency is required',
      },
      evidence: { stage: 'author', runId, executed: false, attempt, reason: 'missing-runner' },
      patch: [],
    };
  }

  let outcome: AuthorAttemptOutcome<D>;
  try {
    outcome = await deps.runAttempt({ ...input.ask, askText, attempt });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      exit: 'failed',
      outcome: 'failed',
      result: {
        stage: 'author',
        attempt,
        grounded: false,
        goalFile: '',
        decision: null,
        timeboxStopped: false,
        reason,
      },
      evidence: { stage: 'author', runId, executed: true, attempt, error: reason },
      patch: [],
    };
  }

  const timeboxStopped = outcome.kind === 'stopped-by-timebox';
  const grounded = outcome.kind === 'authored' ? outcome.grounded : false;
  const verdict = classifyAuthorPreflightAttempt({ grounded, attempt, maxAttempts, timeboxStopped });

  return {
    exit: verdict.exit,
    outcome: verdict.outcome,
    result: {
      stage: 'author',
      attempt,
      grounded,
      goalFile: outcome.goalFile,
      decision: outcome.kind === 'authored' ? outcome.decision : null,
      timeboxStopped,
      reason: verdict.reason,
    },
    evidence: {
      stage: 'author',
      runId,
      executed: true,
      goalFile: outcome.goalFile,
      grounded,
      attempt,
      timeboxStopped,
      verdict: verdict.exit,
      receipt: { grounded, attempt, exit: verdict.exit },
    },
    patch: [],
  };
}

/** Factory returning a Stage<AuthorStageAsk, AuthorStageResult<D>> bound to explicit dependencies. */
export function createAuthorStage<D = unknown>(
  deps: AuthorStageDeps<D> = {},
): Stage<AuthorStageAsk, AuthorStageResult<D>> {
  return (input) => runAuthorStage(input, deps);
}
