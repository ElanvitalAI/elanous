import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export type OpTurnState = 'idle' | 'running' | 'tool_running' | 'awaiting_approval';

export type OpStallReason =
  | 'approval_wait_stalled'
  | 'turn_duration_exceeded'
  | 'heartbeat_missing'
  | 'mail_backlog_stalled'
  | 'tool_run_stalled';

export type OpSelfHealDirective =
  | 'drain_approval_policy'
  | 'background_long_tool'
  | 'flush_mail_inbox'
  | 'checkpoint_and_resume_turn';

export type OpRescueStage = 'healthy' | 'self_heal_signal' | 'escalate_acting_op' | 'recovered';

export interface NexusOpRescuePolicy {
  schema: number;
  heartbeatIntervalMs: number;
  heartbeatSilenceThresholdMs: number;
  approvalWaitThresholdMs: number;
  turnDurationThresholdMs: number;
  toolRunThresholdMs: number;
  mailBacklogMinPending: number;
  mailStallWindowMs: number;
  selfHealGraceMs: number;
  maxSelfHealAttempts: number;
  escalationTarget: string;
}

export interface OpHeartbeatSample {
  seatId: string;
  turnState: OpTurnState;
  turnStartedAtMs?: number | null;
  toolRunningSinceMs?: number | null;
  approvalWaitingSinceMs?: number | null;
  lastMailProcessedAtMs?: number | null;
  pendingMailCount: number;
  sentAtMs: number;
}

export interface OpRescueTrackerState {
  seatId: string;
  lastHeartbeat: OpHeartbeatSample | null;
  activeIncidentStartedAtMs: number | null;
  selfHealAttempts: number;
  lastSelfHealSentAtMs: number | null;
  escalatedAtMs: number | null;
}

export interface OpRescueEvaluation {
  seatId: string;
  evaluatedAtMs: number;
  stalled: boolean;
  reasons: OpStallReason[];
  stage: OpRescueStage;
  directives: OpSelfHealDirective[];
  escalationTarget: string | null;
  selfHealAttempt: number;
  nextState: OpRescueTrackerState;
  canonicalDigest: string;
}

export interface OpRescueLedgerEntry {
  schema: number;
  evaluatedAtMs: number;
  seatId: string;
  stage: OpRescueStage;
  reasons: OpStallReason[];
  directives: OpSelfHealDirective[];
  escalationTarget: string | null;
  selfHealAttempt: number;
  canonicalDigest: string;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/nexus-op-rescue-signal.yaml',
);

export function loadNexusOpRescuePolicy(
  policyPath = DEFAULT_POLICY_PATH,
): NexusOpRescuePolicy {
  const raw = readFileSync(policyPath, 'utf8');
  const parsed = parseYaml(raw) as Partial<NexusOpRescuePolicy> | null;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`Invalid nexus-op-rescue-signal policy at ${policyPath}`);
  }
  const numKeys: (keyof NexusOpRescuePolicy)[] = [
    'schema',
    'heartbeatIntervalMs',
    'heartbeatSilenceThresholdMs',
    'approvalWaitThresholdMs',
    'turnDurationThresholdMs',
    'toolRunThresholdMs',
    'mailBacklogMinPending',
    'mailStallWindowMs',
    'selfHealGraceMs',
    'maxSelfHealAttempts',
  ];
  for (const key of numKeys) {
    if (typeof parsed[key] !== 'number' || !Number.isFinite(parsed[key] as number)) {
      throw new Error(`Invalid numeric policy field "${key}" in ${policyPath}`);
    }
  }
  if (typeof parsed.escalationTarget !== 'string' || !parsed.escalationTarget.trim()) {
    throw new Error(`Missing escalationTarget in ${policyPath}`);
  }
  return parsed as NexusOpRescuePolicy;
}

export function createInitialOpRescueState(seatId: string): OpRescueTrackerState {
  const normalized = seatId.trim().toUpperCase();
  if (!normalized) throw new Error('seatId must be non-empty');
  return {
    seatId: normalized,
    lastHeartbeat: null,
    activeIncidentStartedAtMs: null,
    selfHealAttempts: 0,
    lastSelfHealSentAtMs: null,
    escalatedAtMs: null,
  };
}

export function recordOpHeartbeat(
  state: OpRescueTrackerState,
  sample: OpHeartbeatSample,
): OpRescueTrackerState {
  const prev = state.lastHeartbeat;
  if (prev && sample.sentAtMs < prev.sentAtMs) {
    return state;
  }
  return {
    ...state,
    lastHeartbeat: { ...sample, seatId: state.seatId },
  };
}

function detectStallReasons(
  hb: OpHeartbeatSample | null,
  nowMs: number,
  policy: NexusOpRescuePolicy,
): OpStallReason[] {
  if (!hb) {
    return ['heartbeat_missing'];
  }
  const reasons: OpStallReason[] = [];

  if (nowMs - hb.sentAtMs >= policy.heartbeatSilenceThresholdMs) {
    reasons.push('heartbeat_missing');
  }
  if (
    hb.turnState === 'awaiting_approval' &&
    typeof hb.approvalWaitingSinceMs === 'number' &&
    nowMs - hb.approvalWaitingSinceMs >= policy.approvalWaitThresholdMs
  ) {
    reasons.push('approval_wait_stalled');
  }
  if (
    hb.turnState !== 'idle' &&
    typeof hb.turnStartedAtMs === 'number' &&
    nowMs - hb.turnStartedAtMs >= policy.turnDurationThresholdMs
  ) {
    reasons.push('turn_duration_exceeded');
  }
  if (
    hb.turnState === 'tool_running' &&
    typeof hb.toolRunningSinceMs === 'number' &&
    nowMs - hb.toolRunningSinceMs >= policy.toolRunThresholdMs
  ) {
    reasons.push('tool_run_stalled');
  }
  if (hb.pendingMailCount >= policy.mailBacklogMinPending) {
    const lastProc = hb.lastMailProcessedAtMs;
    if (lastProc == null || nowMs - lastProc >= policy.mailStallWindowMs) {
      reasons.push('mail_backlog_stalled');
    }
  }
  return reasons;
}

function directivesForReasons(reasons: readonly OpStallReason[]): OpSelfHealDirective[] {
  const out = new Set<OpSelfHealDirective>();
  for (const r of reasons) {
    switch (r) {
      case 'approval_wait_stalled':
        out.add('drain_approval_policy');
        break;
      case 'tool_run_stalled':
        out.add('background_long_tool');
        break;
      case 'mail_backlog_stalled':
        out.add('flush_mail_inbox');
        break;
      case 'turn_duration_exceeded':
      case 'heartbeat_missing':
        out.add('checkpoint_and_resume_turn');
        break;
    }
  }
  return [...out].sort((a, b) => a.localeCompare(b));
}

function appendRescueLedger(ledgerPath: string, entry: OpRescueLedgerEntry): void {
  mkdirSync(dirname(ledgerPath), { recursive: true });
  appendFileSync(ledgerPath, `${JSON.stringify(entry)}\n`, 'utf8');
}

export function readOpRescueLedger(ledgerPath: string): OpRescueLedgerEntry[] {
  if (!existsSync(ledgerPath)) return [];
  const raw = readFileSync(ledgerPath, 'utf8').trim();
  if (!raw) return [];
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as OpRescueLedgerEntry);
}

/**
 * Evaluates OP liveness from Nexus perspective and drives the rescue ladder:
 *   healthy -> self_heal_signal (up to maxSelfHealAttempts spaced by selfHealGraceMs) -> escalate_acting_op
 *   and automatically transitions to `recovered` once a healthy heartbeat clears all stall signals.
 */
export function evaluateOpRescueLadder(
  state: OpRescueTrackerState,
  nowMs: number,
  options?: { policy?: NexusOpRescuePolicy; ledgerPath?: string },
): OpRescueEvaluation {
  const policy = options?.policy ?? loadNexusOpRescuePolicy();
  const reasons = detectStallReasons(state.lastHeartbeat, nowMs, policy);
  const stalled = reasons.length > 0;

  let stage: OpRescueStage;
  let directives: OpSelfHealDirective[] = [];
  let escalationTarget: string | null = null;
  let nextState: OpRescueTrackerState;
  let shouldLog = false;

  if (!stalled) {
    const wasInIncident = state.activeIncidentStartedAtMs !== null;
    stage = wasInIncident ? 'recovered' : 'healthy';
    shouldLog = wasInIncident;
    nextState = {
      ...state,
      activeIncidentStartedAtMs: null,
      selfHealAttempts: 0,
      lastSelfHealSentAtMs: null,
      escalatedAtMs: null,
    };
  } else {
    const incidentStart = state.activeIncidentStartedAtMs ?? nowMs;
    const graceElapsed =
      state.lastSelfHealSentAtMs === null ||
      nowMs - state.lastSelfHealSentAtMs >= policy.selfHealGraceMs;

    if (state.escalatedAtMs !== null) {
      stage = 'escalate_acting_op';
      escalationTarget = policy.escalationTarget;
      nextState = { ...state, activeIncidentStartedAtMs: incidentStart };
    } else if (state.selfHealAttempts < policy.maxSelfHealAttempts) {
      stage = 'self_heal_signal';
      directives = directivesForReasons(reasons);
      if (graceElapsed) {
        const nextAttempts = state.selfHealAttempts + 1;
        shouldLog = true;
        nextState = {
          ...state,
          activeIncidentStartedAtMs: incidentStart,
          selfHealAttempts: nextAttempts,
          lastSelfHealSentAtMs: nowMs,
        };
      } else {
        nextState = { ...state, activeIncidentStartedAtMs: incidentStart };
      }
    } else if (graceElapsed) {
      stage = 'escalate_acting_op';
      escalationTarget = policy.escalationTarget;
      shouldLog = true;
      nextState = {
        ...state,
        activeIncidentStartedAtMs: incidentStart,
        escalatedAtMs: nowMs,
      };
    } else {
      stage = 'self_heal_signal';
      directives = directivesForReasons(reasons);
      nextState = { ...state, activeIncidentStartedAtMs: incidentStart };
    }
  }

  const payload = {
    schema: policy.schema,
    evaluatedAtMs: nowMs,
    seatId: state.seatId,
    stage,
    reasons,
    directives,
    escalationTarget,
    selfHealAttempt: nextState.selfHealAttempts,
  };
  const canonicalDigest = createHash('sha256')
    .update(JSON.stringify(payload))
    .digest('hex');

  if (options?.ledgerPath && shouldLog) {
    appendRescueLedger(options.ledgerPath, {
      ...payload,
      canonicalDigest,
    });
  }

  return {
    seatId: state.seatId,
    evaluatedAtMs: nowMs,
    stalled,
    reasons,
    stage,
    directives,
    escalationTarget,
    selfHealAttempt: nextState.selfHealAttempts,
    nextState,
    canonicalDigest,
  };
}
