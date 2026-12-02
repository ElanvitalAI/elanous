import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { debug } from '../../debug/log.js';
import type { Stage, StageExit, StageInput, StageOutput } from './envelope.js';

export type PreserveFailureStage = 'review-blocked' | 'gate-failed' | 'aborted';
export type PreserveDisposition = 'draft-pr' | 'branch-only' | 'worktree-only';

export interface SiStagePreservePolicy {
  readonly version: number;
  readonly allowedFailureStages: readonly PreserveFailureStage[];
  readonly defaultDisposition: PreserveDisposition;
  readonly preserveWorktreeOnPushFailure: boolean;
  readonly pushFailureExit: StageExit;
  readonly maxReasonChars: number;
}

export interface PreserveStageAsk {
  readonly runId: string;
  readonly stage: PreserveFailureStage;
  readonly reason: string;
  readonly worktreePath: string;
  readonly branch: string;
  readonly title: string;
  readonly disposition?: PreserveDisposition;
  readonly childSummary?: string;
  readonly persistSummary?: (payload: {
    readonly runId: string;
    readonly stage: PreserveFailureStage;
    readonly reason: string;
    readonly childSummary: string;
  }) => Promise<string | undefined> | string | undefined;
  readonly preserveBranch?: (ctx: {
    readonly cwd: string;
    readonly branch: string;
    readonly title: string;
  }) => Promise<boolean> | boolean;
  readonly openDraftPr?: (ctx: {
    readonly cwd: string;
    readonly branch: string;
    readonly title: string;
    readonly reason: string;
  }) => Promise<{ readonly url: string; readonly number: number }> | { readonly url: string; readonly number: number };
  readonly policy?: SiStagePreservePolicy;
}

export interface PreserveStageResult {
  readonly preserved: boolean;
  readonly mode: 'draft-pr' | 'branch' | 'worktree-only' | 'none';
  readonly worktreePath: string;
  readonly branch: string;
  readonly summaryArtifactRef: string | null;
  readonly prUrl: string | null;
  readonly prNumber: number | null;
  readonly warnings: readonly string[];
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../../graphs/policies/si-stage-preserve.yaml',
);

const VALID_STAGES: ReadonlySet<string> = new Set(['review-blocked', 'gate-failed', 'aborted']);
const VALID_DISPOSITIONS: ReadonlySet<string> = new Set(['draft-pr', 'branch-only', 'worktree-only']);
const VALID_EXITS: ReadonlySet<string> = new Set(['done', 'rework', 'needs-human', 'failed']);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function parseSiStagePreservePolicy(raw: unknown): SiStagePreservePolicy {
  const doc = asRecord(raw);
  if (
    !doc
    || typeof doc.version !== 'number' || !Number.isInteger(doc.version) || doc.version <= 0
    || !Array.isArray(doc.allowed_failure_stages) || doc.allowed_failure_stages.length === 0
    || !doc.allowed_failure_stages.every((s) => typeof s === 'string' && VALID_STAGES.has(s))
    || typeof doc.default_disposition !== 'string' || !VALID_DISPOSITIONS.has(doc.default_disposition)
    || typeof doc.preserve_worktree_on_push_failure !== 'boolean'
    || typeof doc.push_failure_exit !== 'string' || !VALID_EXITS.has(doc.push_failure_exit)
    || typeof doc.max_reason_chars !== 'number' || !Number.isInteger(doc.max_reason_chars) || doc.max_reason_chars <= 0
  ) {
    throw new Error('si-stage-preserve policy invalid');
  }
  return Object.freeze({
    version: doc.version,
    allowedFailureStages: Object.freeze([...doc.allowed_failure_stages] as PreserveFailureStage[]),
    defaultDisposition: doc.default_disposition as PreserveDisposition,
    preserveWorktreeOnPushFailure: doc.preserve_worktree_on_push_failure,
    pushFailureExit: doc.push_failure_exit as StageExit,
    maxReasonChars: doc.max_reason_chars,
  });
}

let cachedPolicy: SiStagePreservePolicy | undefined;

export function loadSiStagePreservePolicy(policyPath: string = DEFAULT_POLICY_PATH): SiStagePreservePolicy {
  if (policyPath === DEFAULT_POLICY_PATH && cachedPolicy) return cachedPolicy;
  const parsed = parseSiStagePreservePolicy(parseYaml(readFileSync(policyPath, 'utf8')));
  if (policyPath === DEFAULT_POLICY_PATH) cachedPolicy = parsed;
  return parsed;
}

/**
 * W3 3b failure-preservation stage (`SI-STAGE-PRESERVE`):
 * Preserves child summary artifacts, pushes the blocked branch (or opens a draft PR),
 * and falls back safely to worktree preservation (`needs-human`) if remote push fails.
 */
export const runPreserveStage: Stage<PreserveStageAsk, PreserveStageResult> = async (
  input: StageInput<PreserveStageAsk>,
): Promise<StageOutput<PreserveStageResult>> => {
  const { ask } = input;
  const policy = ask.policy ?? loadSiStagePreservePolicy();
  const warnings: string[] = [];

  if (!ask.runId?.trim() || !ask.worktreePath?.trim() || !ask.branch?.trim()) {
    const result: PreserveStageResult = {
      preserved: false,
      mode: 'none',
      worktreePath: ask.worktreePath ?? '',
      branch: ask.branch ?? '',
      summaryArtifactRef: null,
      prUrl: null,
      prNumber: null,
      warnings: ['missing runId, worktreePath, or branch'],
    };
    return { exit: 'failed', outcome: 'invalid-preserve-input', result, evidence: { warnings: result.warnings }, patch: [] };
  }

  if (!policy.allowedFailureStages.includes(ask.stage)) {
    const result: PreserveStageResult = {
      preserved: false,
      mode: 'none',
      worktreePath: ask.worktreePath,
      branch: ask.branch,
      summaryArtifactRef: null,
      prUrl: null,
      prNumber: null,
      warnings: [`unsupported failure stage: ${String(ask.stage)}`],
    };
    return { exit: 'failed', outcome: 'unsupported-stage', result, evidence: { stage: ask.stage }, patch: [] };
  }

  const boundedReason = ask.reason.slice(0, policy.maxReasonChars);
  let summaryArtifactRef: string | null = null;
  if (ask.childSummary !== undefined && ask.persistSummary) {
    try {
      const ref = await ask.persistSummary({
        runId: ask.runId,
        stage: ask.stage,
        reason: boundedReason,
        childSummary: ask.childSummary,
      });
      summaryArtifactRef = ref ?? null;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      warnings.push(`summary-artifact-failed: ${msg}`);
      debug.log('si.stage.preserve', 'summary-artifact-failed', { runId: ask.runId, stage: ask.stage, error: msg }, { level: 'warn' });
    }
  }

  const disposition = ask.disposition ?? policy.defaultDisposition;
  if (disposition === 'worktree-only') {
    const result: PreserveStageResult = {
      preserved: true,
      mode: 'worktree-only',
      worktreePath: ask.worktreePath,
      branch: ask.branch,
      summaryArtifactRef,
      prUrl: null,
      prNumber: null,
      warnings: Object.freeze(warnings),
    };
    debug.log('si.stage.preserve', 'worktree-preserved', { runId: ask.runId, stage: ask.stage, branch: ask.branch });
    return { exit: 'done', outcome: 'worktree-preserved', result, evidence: { mode: result.mode, summaryArtifactRef }, patch: [] };
  }

  let branchPushed = false;
  if (ask.preserveBranch) {
    try {
      branchPushed = await ask.preserveBranch({
        cwd: ask.worktreePath,
        branch: ask.branch,
        title: ask.title,
      });
    } catch (error) {
      warnings.push(`branch-push-error: ${error instanceof Error ? error.message : String(error)}`);
      branchPushed = false;
    }
  }

  if (!branchPushed) {
    warnings.push('branch push did not succeed; worktree kept intact');
    const result: PreserveStageResult = {
      preserved: policy.preserveWorktreeOnPushFailure,
      mode: policy.preserveWorktreeOnPushFailure ? 'worktree-only' : 'none',
      worktreePath: ask.worktreePath,
      branch: ask.branch,
      summaryArtifactRef,
      prUrl: null,
      prNumber: null,
      warnings: Object.freeze(warnings),
    };
    debug.log('si.stage.preserve', 'push-failed-worktree-kept', { runId: ask.runId, stage: ask.stage, branch: ask.branch }, { level: 'warn' });
    return {
      exit: policy.pushFailureExit,
      outcome: 'worktree-fallback-needs-human',
      result,
      evidence: { mode: result.mode, warnings: result.warnings, summaryArtifactRef },
      patch: [],
    };
  }

  if (disposition === 'draft-pr' && ask.openDraftPr) {
    try {
      const pr = await ask.openDraftPr({
        cwd: ask.worktreePath,
        branch: ask.branch,
        title: ask.title,
        reason: boundedReason,
      });
      const result: PreserveStageResult = {
        preserved: true,
        mode: 'draft-pr',
        worktreePath: ask.worktreePath,
        branch: ask.branch,
        summaryArtifactRef,
        prUrl: pr.url,
        prNumber: pr.number,
        warnings: Object.freeze(warnings),
      };
      debug.log('si.stage.preserve', 'draft-pr-preserved', { runId: ask.runId, stage: ask.stage, prNumber: pr.number });
      return {
        exit: 'done',
        outcome: 'draft-pr-preserved',
        result,
        evidence: { mode: result.mode, prUrl: pr.url, prNumber: pr.number, summaryArtifactRef },
        patch: [],
      };
    } catch (error) {
      warnings.push(`draft-pr-failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const result: PreserveStageResult = {
    preserved: true,
    mode: 'branch',
    worktreePath: ask.worktreePath,
    branch: ask.branch,
    summaryArtifactRef,
    prUrl: null,
    prNumber: null,
    warnings: Object.freeze(warnings),
  };
  debug.log('si.stage.preserve', 'branch-preserved', { runId: ask.runId, stage: ask.stage, branch: ask.branch });
  return {
    exit: 'done',
    outcome: 'branch-preserved',
    result,
    evidence: { mode: result.mode, branch: ask.branch, summaryArtifactRef, warnings: result.warnings },
    patch: [],
  };
};
