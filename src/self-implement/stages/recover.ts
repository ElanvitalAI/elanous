import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { debug } from '../../debug/log.js';
import type { FailureEvent, FailureSource } from '../heal-intake.js';
import type { Stage, StageExit, StageInput, StageOutput } from './envelope.js';

export interface SiStageRecoverPolicy {
  readonly version: number;
  readonly allowedFailureSources: readonly FailureSource[];
  readonly skipInPod: boolean;
  readonly maxRelaunchAttempts: number;
  readonly exhaustedExit: StageExit;
}

export interface RecoverRelaunchOutcome {
  readonly ok: boolean;
  readonly runId?: string;
  readonly reason?: string;
}

export interface RecoverStageAsk {
  readonly event: FailureEvent;
  readonly stateRoot: string;
  readonly attemptCount?: number;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly recordFailure?: (event: FailureEvent, root: string) => { readonly folded: boolean };
  readonly relaunch?: (input: {
    readonly event: FailureEvent;
    readonly stateRoot: string;
  }) => Promise<RecoverRelaunchOutcome> | RecoverRelaunchOutcome;
  readonly policy?: SiStageRecoverPolicy;
}

export interface RecoverStageResult {
  readonly action:
    | 'recorded'
    | 'folded'
    | 'deferred-in-pod'
    | 'relaunched'
    | 'needs-human'
    | 'rejected';
  readonly folded: boolean;
  readonly relaunchTriggered: boolean;
  readonly relaunchRunId: string | null;
  readonly reason: string;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../../graphs/policies/si-stage-recover.yaml',
);

const VALID_SOURCES: ReadonlySet<string> = new Set(['release-run', 'harness-run', 'loop-tick', 'cron']);
const VALID_EXITS: ReadonlySet<string> = new Set(['done', 'rework', 'needs-human', 'failed']);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function parseSiStageRecoverPolicy(raw: unknown): SiStageRecoverPolicy {
  const doc = asRecord(raw);
  if (
    !doc
    || typeof doc.version !== 'number' || !Number.isInteger(doc.version) || doc.version <= 0
    || !Array.isArray(doc.allowed_failure_sources) || doc.allowed_failure_sources.length === 0
    || !doc.allowed_failure_sources.every((s) => typeof s === 'string' && VALID_SOURCES.has(s))
    || typeof doc.skip_in_pod !== 'boolean'
    || typeof doc.max_relaunch_attempts !== 'number' || !Number.isInteger(doc.max_relaunch_attempts) || doc.max_relaunch_attempts <= 0
    || typeof doc.exhausted_exit !== 'string' || !VALID_EXITS.has(doc.exhausted_exit)
  ) {
    throw new Error('si-stage-recover policy invalid');
  }
  return Object.freeze({
    version: doc.version,
    allowedFailureSources: Object.freeze([...doc.allowed_failure_sources] as FailureSource[]),
    skipInPod: doc.skip_in_pod,
    maxRelaunchAttempts: doc.max_relaunch_attempts,
    exhaustedExit: doc.exhausted_exit as StageExit,
  });
}

let cachedPolicy: SiStageRecoverPolicy | undefined;

export function loadSiStageRecoverPolicy(policyPath: string = DEFAULT_POLICY_PATH): SiStageRecoverPolicy {
  if (policyPath === DEFAULT_POLICY_PATH && cachedPolicy) return cachedPolicy;
  const parsed = parseSiStageRecoverPolicy(parseYaml(readFileSync(policyPath, 'utf8')));
  if (policyPath === DEFAULT_POLICY_PATH) cachedPolicy = parsed;
  return parsed;
}

/**
 * W4 4d recovery stage (`SI-STAGE-RECOVER`):
 * Validates and folds failure intake events, defers loop launch inside Pods,
 * enforces bounded relaunch caps (`needs-human` when exhausted), and triggers
 * host-side recovery relaunch cleanly.
 */
export const runRecoverStage: Stage<RecoverStageAsk, RecoverStageResult> = async (
  input: StageInput<RecoverStageAsk>,
): Promise<StageOutput<RecoverStageResult>> => {
  const { ask } = input;
  const policy = ask.policy ?? loadSiStageRecoverPolicy();
  const ev = ask.event;

  if (
    !ev
    || !policy.allowedFailureSources.includes(ev.source)
    || !ev.kind?.trim()
    || !ev.ref?.trim()
    || !ev.summary?.trim()
    || !Number.isFinite(Date.parse(ev.at))
    || !ask.stateRoot?.trim()
  ) {
    const result: RecoverStageResult = {
      action: 'rejected',
      folded: false,
      relaunchTriggered: false,
      relaunchRunId: null,
      reason: 'invalid failure event or missing stateRoot',
    };
    return { exit: 'failed', outcome: 'invalid-failure-event', result, evidence: { reason: result.reason }, patch: [] };
  }

  let folded = false;
  if (ask.recordFailure) {
    folded = ask.recordFailure(ev, ask.stateRoot).folded;
  }

  const env = ask.env ?? {};
  if (policy.skipInPod && typeof env.ELANOUS_POD_NAME === 'string' && env.ELANOUS_POD_NAME.trim().length > 0) {
    const result: RecoverStageResult = {
      action: 'deferred-in-pod',
      folded,
      relaunchTriggered: false,
      relaunchRunId: null,
      reason: 'recovery loop deferred inside Pod; host intake owns relaunch',
    };
    debug.log('si.stage.recover', 'deferred-in-pod', { source: ev.source, kind: ev.kind, ref: ev.ref, folded });
    return { exit: 'done', outcome: 'deferred-in-pod', result, evidence: { folded, pod: env.ELANOUS_POD_NAME }, patch: [] };
  }

  if (folded) {
    const result: RecoverStageResult = {
      action: 'folded',
      folded: true,
      relaunchTriggered: false,
      relaunchRunId: null,
      reason: 'duplicate failure event folded within window',
    };
    debug.log('si.stage.recover', 'folded-duplicate', { source: ev.source, kind: ev.kind, ref: ev.ref });
    return { exit: 'done', outcome: 'folded-duplicate', result, evidence: { folded: true, ref: ev.ref }, patch: [] };
  }

  const attempts = ask.attemptCount ?? 0;
  if (attempts >= policy.maxRelaunchAttempts) {
    const result: RecoverStageResult = {
      action: 'needs-human',
      folded: false,
      relaunchTriggered: false,
      relaunchRunId: null,
      reason: `recovery relaunch cap reached (${attempts}/${policy.maxRelaunchAttempts})`,
    };
    debug.log('si.stage.recover', 'recovery-budget-exhausted', { source: ev.source, kind: ev.kind, ref: ev.ref, attempts });
    return {
      exit: policy.exhaustedExit,
      outcome: 'recovery-budget-exhausted',
      result,
      evidence: { attempts, maxRelaunchAttempts: policy.maxRelaunchAttempts },
      patch: [],
    };
  }

  if (!ask.relaunch) {
    const result: RecoverStageResult = {
      action: 'recorded',
      folded: false,
      relaunchTriggered: false,
      relaunchRunId: null,
      reason: 'failure recorded for host recovery loop',
    };
    debug.log('si.stage.recover', 'recorded-for-recovery', { source: ev.source, kind: ev.kind, ref: ev.ref });
    return { exit: 'done', outcome: 'recorded-for-recovery', result, evidence: { source: ev.source, ref: ev.ref }, patch: [] };
  }

  try {
    const rel = await ask.relaunch({ event: ev, stateRoot: ask.stateRoot });
    if (rel.ok) {
      const result: RecoverStageResult = {
        action: 'relaunched',
        folded: false,
        relaunchTriggered: true,
        relaunchRunId: rel.runId ?? null,
        reason: rel.reason ?? 'recovery relaunch started',
      };
      debug.log('si.stage.recover', 'recovered-relaunched', { source: ev.source, ref: ev.ref, relaunchRunId: result.relaunchRunId });
      return {
        exit: 'done',
        outcome: 'recovered-relaunched',
        result,
        evidence: { relaunchRunId: result.relaunchRunId, ref: ev.ref },
        patch: [],
      };
    }
    const result: RecoverStageResult = {
      action: 'needs-human',
      folded: false,
      relaunchTriggered: true,
      relaunchRunId: rel.runId ?? null,
      reason: rel.reason ?? 'recovery relaunch failed',
    };
    debug.log('si.stage.recover', 'relaunch-failed-needs-human', { source: ev.source, ref: ev.ref, reason: result.reason }, { level: 'warn' });
    return {
      exit: policy.exhaustedExit,
      outcome: 'relaunch-failed-needs-human',
      result,
      evidence: { reason: result.reason, ref: ev.ref },
      patch: [],
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const result: RecoverStageResult = {
      action: 'needs-human',
      folded: false,
      relaunchTriggered: true,
      relaunchRunId: null,
      reason: `recovery relaunch threw: ${msg}`,
    };
    debug.log('si.stage.recover', 'relaunch-failed-needs-human', { source: ev.source, ref: ev.ref, reason: msg }, { level: 'warn' });
    return {
      exit: policy.exhaustedExit,
      outcome: 'relaunch-failed-needs-human',
      result,
      evidence: { reason: msg, ref: ev.ref },
      patch: [],
    };
  }
};
