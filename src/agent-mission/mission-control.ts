// HAND-MISSION-CONTROL (0.4.5 P0 · HAND-MESSAGING §7 ②): parent controller for managed hand missions.
// Controls start / pause / resume, limit-window account & model rotation, approval delegation policy,
// stall detection & wake recovery, and remote host migration with continuous monotonic receipt sequences.
// Queries HAND-CONTRACT capabilities (`supportsHandCapability`) only — zero provider-name branching.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  supportsHandCapability,
  type HandApprovalDecision,
  type HandDeclaration,
  type HandLimitWindow,
} from '../kit/hand/declaration.js';
import { validateHandEvent, type HandTerminalEvent } from '../kit/hand/contract.js';

export type ApprovalRuleDecision = 'allow' | 'deny' | 'escalate';
export type RotationStrategy =
  | 'same_hand_alternate_account'
  | 'fallback_model_same_account'
  | 'alternate_hand_capable_resume';

export interface ApprovalAllowRule {
  readonly id: string;
  readonly actions: readonly string[];
  readonly requireWorkspaceScope: boolean;
  readonly decision: 'allow';
}

export interface ApprovalDenyRule {
  readonly id: string;
  readonly actions: readonly string[];
  readonly decision: 'deny';
}

export interface HandMissionControlPolicy {
  readonly schema: 1;
  readonly approvalDelegation: {
    readonly defaultAction: ApprovalRuleDecision;
    readonly allowRules: readonly ApprovalAllowRule[];
    readonly denyRules: readonly ApprovalDenyRule[];
  };
  readonly limitWindowRotation: {
    readonly windowPreference: readonly HandLimitWindow[];
    readonly rotationOrder: readonly RotationStrategy[];
    readonly cooldownBufferSec: number;
    readonly maxRotationsPerMission: number;
  };
  readonly stallRecovery: {
    readonly stallThresholdSec: number;
    readonly maxWakeAttempts: number;
    readonly wakeBackoffSec: readonly number[];
    readonly escalationAfterMaxWakes: string;
  };
  readonly hostMigration: {
    readonly requireCheckpointBeforeMove: boolean;
    readonly preserveReceiptSequence: boolean;
    readonly maxHandoffGapSec: number;
  };
}

export interface MissionExecutionSlot {
  readonly slotId: string;
  readonly handKind: string;
  readonly accountId: string;
  readonly modelId: string;
  readonly hostId: string;
  readonly declaration: HandDeclaration;
}

export interface MissionCheckpoint {
  readonly checkpointId: string;
  readonly sequence: number;
  readonly summary: string;
  readonly worktreeRef: string;
  readonly capturedAt: string;
  readonly sessionId?: string;
}

export type MissionLifecycleStatus =
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'escalated';

export interface HandApprovalRequest {
  readonly requestId: string;
  readonly action: string;
  readonly targetPath?: string;
  readonly detail?: string;
}

export interface ApprovalOutcome {
  readonly requestId: string;
  readonly action: string;
  readonly decision: ApprovalRuleDecision;
  readonly ruleId: string;
  readonly deliveredToHand: boolean;
  readonly reason: string;
}

export interface MissionControlReceipt {
  readonly sequence: number;
  readonly missionId: string;
  readonly type:
    | 'mission.started'
    | 'mission.paused'
    | 'mission.resumed'
    | 'mission.completed'
    | 'mission.failed'
    | 'mission.exhausted'
    | 'slot.rotated'
    | 'approval.decided'
    | 'approval.escalated'
    | 'mission.woke'
    | 'mission.stall_escalated'
    | 'host.migrated'
    | 'host.migration_failed';
  readonly at: string;
  readonly hostId: string;
  readonly slotId: string;
  readonly accountId: string;
  readonly modelId: string;
  readonly detail: Readonly<Record<string, unknown>>;
}

export interface MissionControlState {
  readonly schema: 1;
  readonly missionId: string;
  readonly goal: string;
  readonly workspaceRoot: string;
  readonly status: MissionLifecycleStatus;
  readonly activeSlotId: string;
  readonly hostId: string;
  readonly accountId: string;
  readonly modelId: string;
  readonly handKind: string;
  readonly sessionId: string | null;
  readonly lastSequence: number;
  readonly lastActivityMs: number;
  readonly rotationCount: number;
  readonly wakeAttempts: number;
  readonly exhaustedSlots: Readonly<Record<string, number>>;
  readonly checkpoint: MissionCheckpoint | null;
}

export interface RuntimeStartResult {
  readonly ok: boolean;
  readonly sessionId?: string;
  readonly error?: string;
}

export interface RuntimeActionResult {
  readonly ok: boolean;
  readonly error?: string;
}

export interface HandMissionRuntimePort {
  start(input: {
    readonly missionId: string;
    readonly slot: MissionExecutionSlot;
    readonly goal: string;
    readonly workspaceRoot: string;
    readonly checkpoint?: MissionCheckpoint | null;
    readonly resumeSessionId?: string | null;
  }): RuntimeStartResult;
  interrupt?(input: { readonly missionId: string; readonly slot: MissionExecutionSlot; readonly reason: string }): RuntimeActionResult;
  stop(input: { readonly missionId: string; readonly slot: MissionExecutionSlot; readonly reason: string }): RuntimeActionResult;
  steer?(input: { readonly missionId: string; readonly slot: MissionExecutionSlot; readonly prompt: string }): RuntimeActionResult;
  wake(input: { readonly missionId: string; readonly slot: MissionExecutionSlot; readonly prompt: string }): RuntimeActionResult;
  resolveApproval(input: {
    readonly missionId: string;
    readonly slot: MissionExecutionSlot;
    readonly requestId: string;
    readonly decision: HandApprovalDecision;
  }): RuntimeActionResult;
}

export interface ReceiptContinuityCheck {
  readonly ok: boolean;
  readonly count: number;
  readonly hostsSeen: readonly string[];
  readonly errors: readonly string[];
}

export interface HandMissionControllerDeps {
  readonly stateRoot: string;
  readonly policy: HandMissionControlPolicy;
  readonly slots: readonly MissionExecutionSlot[];
  readonly runtime: HandMissionRuntimePort;
  readonly now: () => number;
}

const VALID_ROTATION_STRATEGIES = new Set<RotationStrategy>([
  'same_hand_alternate_account',
  'fallback_model_same_account',
  'alternate_hand_capable_resume',
]);
const VALID_LIMIT_WINDOWS = new Set<HandLimitWindow>(['five_hour', 'weekly']);
const VALID_DEFAULT_ACTIONS = new Set<ApprovalRuleDecision>(['allow', 'deny', 'escalate']);

export const handMissionControlPolicyPath = (root = resolve(import.meta.dir, '../..')): string =>
  join(root, 'graphs', 'policies', 'hand-mission-control.yaml');

export const missionControlDir = (stateRoot: string, missionId: string): string =>
  join(stateRoot, 'mission-control', missionId);

export const missionStatePath = (stateRoot: string, missionId: string): string =>
  join(missionControlDir(stateRoot, missionId), 'state.json');

export const missionReceiptsPath = (stateRoot: string, missionId: string): string =>
  join(missionControlDir(stateRoot, missionId), 'receipts.jsonl');

function requirePositiveInt(raw: unknown, label: string, min = 1): number {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < min) {
    throw new Error(`hand-mission-control policy: invalid ${label}`);
  }
  return raw;
}

export function parseHandMissionControlPolicy(text: string): HandMissionControlPolicy {
  const v = parseYaml(text) as Record<string, unknown> | null;
  if (!v || v.schema !== 1) throw new Error('hand-mission-control policy: schema must be 1');

  const ad = v.approval_delegation as Record<string, unknown> | undefined;
  if (!ad || typeof ad.default_action !== 'string' || !VALID_DEFAULT_ACTIONS.has(ad.default_action as ApprovalRuleDecision)) {
    throw new Error('hand-mission-control policy: invalid approval_delegation.default_action');
  }
  if (!Array.isArray(ad.allow_rules) || !Array.isArray(ad.deny_rules)) {
    throw new Error('hand-mission-control policy: approval_delegation rules must be arrays');
  }
  const allowRules: ApprovalAllowRule[] = ad.allow_rules.map((item, idx) => {
    const r = item as Record<string, unknown> | null;
    if (!r || typeof r.id !== 'string' || !Array.isArray(r.actions) || r.actions.length === 0 || r.decision !== 'allow') {
      throw new Error(`hand-mission-control policy: invalid approval_delegation.allow_rules[${idx}]`);
    }
    return {
      id: r.id.trim(),
      actions: r.actions.map(a => String(a)),
      requireWorkspaceScope: r.require_workspace_scope === true,
      decision: 'allow',
    };
  });
  const denyRules: ApprovalDenyRule[] = ad.deny_rules.map((item, idx) => {
    const r = item as Record<string, unknown> | null;
    if (!r || typeof r.id !== 'string' || !Array.isArray(r.actions) || r.actions.length === 0 || r.decision !== 'deny') {
      throw new Error(`hand-mission-control policy: invalid approval_delegation.deny_rules[${idx}]`);
    }
    return {
      id: r.id.trim(),
      actions: r.actions.map(a => String(a)),
      decision: 'deny',
    };
  });

  const lr = v.limit_window_rotation as Record<string, unknown> | undefined;
  if (!lr || !Array.isArray(lr.window_preference) || lr.window_preference.length === 0 || !Array.isArray(lr.rotation_order) || lr.rotation_order.length === 0) {
    throw new Error('hand-mission-control policy: invalid limit_window_rotation');
  }
  const windowPreference = lr.window_preference.map((w) => {
    if (typeof w !== 'string' || !VALID_LIMIT_WINDOWS.has(w as HandLimitWindow)) {
      throw new Error(`hand-mission-control policy: invalid limit window ${String(w)}`);
    }
    return w as HandLimitWindow;
  });
  const rotationOrder = lr.rotation_order.map((s) => {
    if (typeof s !== 'string' || !VALID_ROTATION_STRATEGIES.has(s as RotationStrategy)) {
      throw new Error(`hand-mission-control policy: invalid rotation strategy ${String(s)}`);
    }
    return s as RotationStrategy;
  });

  const sr = v.stall_recovery as Record<string, unknown> | undefined;
  if (!sr || !Array.isArray(sr.wake_backoff_sec) || sr.wake_backoff_sec.length === 0 || typeof sr.escalation_after_max_wakes !== 'string') {
    throw new Error('hand-mission-control policy: invalid stall_recovery');
  }
  const wakeBackoffSec = sr.wake_backoff_sec.map((n, i) => requirePositiveInt(n, `stall_recovery.wake_backoff_sec[${i}]`, 1));

  const hm = v.host_migration as Record<string, unknown> | undefined;
  if (!hm || typeof hm.require_checkpoint_before_move !== 'boolean' || typeof hm.preserve_receipt_sequence !== 'boolean') {
    throw new Error('hand-mission-control policy: invalid host_migration');
  }

  return {
    schema: 1,
    approvalDelegation: {
      defaultAction: ad.default_action as ApprovalRuleDecision,
      allowRules,
      denyRules,
    },
    limitWindowRotation: {
      windowPreference,
      rotationOrder,
      cooldownBufferSec: requirePositiveInt(lr.cooldown_buffer_sec, 'limit_window_rotation.cooldown_buffer_sec', 0),
      maxRotationsPerMission: requirePositiveInt(lr.max_rotations_per_mission, 'limit_window_rotation.max_rotations_per_mission', 1),
    },
    stallRecovery: {
      stallThresholdSec: requirePositiveInt(sr.stall_threshold_sec, 'stall_recovery.stall_threshold_sec', 1),
      maxWakeAttempts: requirePositiveInt(sr.max_wake_attempts, 'stall_recovery.max_wake_attempts', 1),
      wakeBackoffSec,
      escalationAfterMaxWakes: sr.escalation_after_max_wakes.trim(),
    },
    hostMigration: {
      requireCheckpointBeforeMove: hm.require_checkpoint_before_move,
      preserveReceiptSequence: hm.preserve_receipt_sequence,
      maxHandoffGapSec: requirePositiveInt(hm.max_handoff_gap_sec, 'host_migration.max_handoff_gap_sec', 1),
    },
  };
}

let memo: { path: string; mtimeMs: number; policy: HandMissionControlPolicy | null } | null = null;
export function liveHandMissionControlPolicy(path = handMissionControlPolicyPath()): HandMissionControlPolicy | null {
  try {
    const mtimeMs = statSync(path).mtimeMs;
    if (memo && memo.path === path && memo.mtimeMs === mtimeMs) return memo.policy;
    let policy: HandMissionControlPolicy | null = null;
    try { policy = parseHandMissionControlPolicy(readFileSync(path, 'utf8')); } catch { policy = null; }
    memo = { path, mtimeMs, policy };
    return policy;
  } catch {
    return null;
  }
}

function isInsideWorkspace(workspaceRoot: string, targetPath: string): boolean {
  const rootAbs = resolve(workspaceRoot);
  const targetAbs = isAbsolute(targetPath) ? resolve(targetPath) : resolve(rootAbs, targetPath);
  const rel = relative(rootAbs, targetAbs);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function writeJsonAtomic(filePath: string, value: unknown): void {
  mkdirSync(join(filePath, '..'), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Math.floor(Math.random() * 1e9)}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 1)}\n`);
  renameSync(tmp, filePath);
}

export function readMissionState(stateRoot: string, missionId: string): MissionControlState | null {
  const p = missionStatePath(stateRoot, missionId);
  if (!existsSync(p)) return null;
  try {
    const parsed = JSON.parse(readFileSync(p, 'utf8')) as Partial<MissionControlState>;
    if (parsed.schema !== 1 || parsed.missionId !== missionId) return null;
    return parsed as MissionControlState;
  } catch {
    return null;
  }
}

export function readMissionReceipts(stateRoot: string, missionId: string): MissionControlReceipt[] {
  const p = missionReceiptsPath(stateRoot, missionId);
  if (!existsSync(p)) return [];
  const lines = readFileSync(p, 'utf8').split('\n').map(l => l.trim()).filter(Boolean);
  return lines.map(l => JSON.parse(l) as MissionControlReceipt);
}

/** Verify strictly contiguous 1..N receipt sequences, unbroken missionId, and monotonic timestamps across hosts/rotations. */
export function verifyReceiptContinuity(receipts: readonly MissionControlReceipt[]): ReceiptContinuityCheck {
  const errors: string[] = [];
  const hostsSeen: string[] = [];
  if (receipts.length === 0) {
    return { ok: false, count: 0, hostsSeen, errors: ['no receipts recorded'] };
  }
  const missionId = receipts[0]!.missionId;
  let prevMs = -Infinity;
  for (let i = 0; i < receipts.length; i++) {
    const r = receipts[i]!;
    const expectedSeq = i + 1;
    if (r.sequence !== expectedSeq) {
      errors.push(`sequence gap/mismatch at index ${i}: expected ${expectedSeq}, got ${r.sequence}`);
    }
    if (r.missionId !== missionId) {
      errors.push(`missionId changed at seq ${r.sequence}: expected ${missionId}, got ${r.missionId}`);
    }
    const ms = Date.parse(r.at);
    if (!Number.isFinite(ms)) {
      errors.push(`invalid timestamp at seq ${r.sequence}: ${r.at}`);
    } else if (ms < prevMs) {
      errors.push(`timestamp regressed at seq ${r.sequence}: ${r.at}`);
    } else {
      prevMs = ms;
    }
    if (!hostsSeen.includes(r.hostId)) hostsSeen.push(r.hostId);
  }
  return { ok: errors.length === 0, count: receipts.length, hostsSeen, errors };
}

export class HandMissionController {
  private readonly deps: HandMissionControllerDeps;
  private readonly slotMap: ReadonlyMap<string, MissionExecutionSlot>;

  constructor(deps: HandMissionControllerDeps) {
    this.deps = deps;
    this.slotMap = new Map(deps.slots.map(s => [s.slotId, s]));
  }

  private getSlot(slotId: string): MissionExecutionSlot {
    const slot = this.slotMap.get(slotId);
    if (!slot) throw new Error(`unknown mission slot: ${slotId}`);
    return slot;
  }

  private mustState(missionId: string): MissionControlState {
    const s = readMissionState(this.deps.stateRoot, missionId);
    if (!s) throw new Error(`mission not found: ${missionId}`);
    return s;
  }

  private persist(state: MissionControlState): MissionControlState {
    writeJsonAtomic(missionStatePath(this.deps.stateRoot, state.missionId), state);
    return state;
  }

  private appendReceipt(
    state: MissionControlState,
    type: MissionControlReceipt['type'],
    detail: Readonly<Record<string, unknown>>,
    overrideSlot?: MissionExecutionSlot,
  ): { state: MissionControlState; receipt: MissionControlReceipt } {
    const seq = state.lastSequence + 1;
    const slot = overrideSlot ?? this.getSlot(state.activeSlotId);
    const receipt: MissionControlReceipt = {
      sequence: seq,
      missionId: state.missionId,
      type,
      at: new Date(this.deps.now()).toISOString(),
      hostId: slot.hostId,
      slotId: slot.slotId,
      accountId: slot.accountId,
      modelId: slot.modelId,
      detail,
    };
    const path = missionReceiptsPath(this.deps.stateRoot, state.missionId);
    mkdirSync(join(path, '..'), { recursive: true });
    appendFileSync(path, `${JSON.stringify(receipt)}\n`);
    const nextState: MissionControlState = { ...state, lastSequence: seq };
    return { state: this.persist(nextState), receipt };
  }

  /** Start a managed mission on an initial execution slot. */
  startMission(input: {
    readonly missionId: string;
    readonly goal: string;
    readonly workspaceRoot: string;
    readonly slotId: string;
  }): { readonly ok: boolean; readonly state: MissionControlState; readonly receipt: MissionControlReceipt; readonly error?: string } {
    const slot = this.getSlot(input.slotId);
    const nowMs = this.deps.now();
    const started = this.deps.runtime.start({
      missionId: input.missionId,
      slot,
      goal: input.goal,
      workspaceRoot: input.workspaceRoot,
    });
    const baseState: MissionControlState = {
      schema: 1,
      missionId: input.missionId,
      goal: input.goal,
      workspaceRoot: input.workspaceRoot,
      status: started.ok ? 'running' : 'failed',
      activeSlotId: slot.slotId,
      hostId: slot.hostId,
      accountId: slot.accountId,
      modelId: slot.modelId,
      handKind: slot.handKind,
      sessionId: started.sessionId ?? null,
      lastSequence: 0,
      lastActivityMs: nowMs,
      rotationCount: 0,
      wakeAttempts: 0,
      exhaustedSlots: {},
      checkpoint: null,
    };
    const { state, receipt } = this.appendReceipt(
      baseState,
      started.ok ? 'mission.started' : 'mission.failed',
      started.ok
        ? { goal: input.goal, sessionId: started.sessionId ?? null, capabilities: slot.declaration.capabilities }
        : { error: started.error ?? 'runtime start failed' },
      slot,
    );
    return { ok: started.ok, state, receipt, ...(started.error ? { error: started.error } : {}) };
  }

  /** Record hand activity (resets stall timer and wake attempt counter). */
  recordActivity(missionId: string): MissionControlState {
    const cur = this.mustState(missionId);
    return this.persist({ ...cur, lastActivityMs: this.deps.now(), wakeAttempts: 0 });
  }

  /** Pause/interrupt an active mission using HAND-CONTRACT `turns.interrupt` capability when available. */
  pauseMission(missionId: string, reason: string, summary = ''): {
    readonly ok: boolean;
    readonly mode: 'interrupt' | 'stop';
    readonly state: MissionControlState;
    readonly receipt: MissionControlReceipt;
  } {
    const cur = this.mustState(missionId);
    const slot = this.getSlot(cur.activeSlotId);
    const canInterrupt = supportsHandCapability(slot.declaration, 'turns.interrupt') && typeof this.deps.runtime.interrupt === 'function';
    const mode: 'interrupt' | 'stop' = canInterrupt ? 'interrupt' : 'stop';
    const res = canInterrupt
      ? this.deps.runtime.interrupt!({ missionId, slot, reason })
      : this.deps.runtime.stop({ missionId, slot, reason });

    const checkpoint: MissionCheckpoint = {
      checkpointId: `chk-${cur.lastSequence + 1}`,
      sequence: cur.lastSequence + 1,
      summary: summary || `paused: ${reason}`,
      worktreeRef: cur.workspaceRoot,
      capturedAt: new Date(this.deps.now()).toISOString(),
      ...(cur.sessionId ? { sessionId: cur.sessionId } : {}),
    };
    const nextBase: MissionControlState = {
      ...cur,
      status: res.ok ? 'paused' : cur.status,
      checkpoint,
      lastActivityMs: this.deps.now(),
    };
    const { state, receipt } = this.appendReceipt(nextBase, 'mission.paused', {
      reason,
      mode,
      ok: res.ok,
      checkpointId: checkpoint.checkpointId,
      ...(res.error ? { error: res.error } : {}),
    });
    return { ok: res.ok, mode, state, receipt };
  }

  /** Resume a paused mission — reuses session iff HAND-CONTRACT `sessions.resume` is true, else starts with checkpoint. */
  resumeMission(missionId: string): {
    readonly ok: boolean;
    readonly mode: 'session-resume' | 'checkpoint-restart';
    readonly state: MissionControlState;
    readonly receipt: MissionControlReceipt;
    readonly error?: string;
  } {
    const cur = this.mustState(missionId);
    const slot = this.getSlot(cur.activeSlotId);
    const canResume = supportsHandCapability(slot.declaration, 'sessions.resume') && Boolean(cur.sessionId);
    const mode: 'session-resume' | 'checkpoint-restart' = canResume ? 'session-resume' : 'checkpoint-restart';
    const res = this.deps.runtime.start({
      missionId,
      slot,
      goal: cur.goal,
      workspaceRoot: cur.workspaceRoot,
      checkpoint: cur.checkpoint,
      resumeSessionId: canResume ? cur.sessionId : null,
    });
    const nextBase: MissionControlState = {
      ...cur,
      status: res.ok ? 'running' : 'failed',
      sessionId: res.sessionId ?? cur.sessionId,
      lastActivityMs: this.deps.now(),
      wakeAttempts: 0,
    };
    const { state, receipt } = this.appendReceipt(
      nextBase,
      res.ok ? 'mission.resumed' : 'mission.failed',
      { mode, sessionId: nextBase.sessionId, ...(res.error ? { error: res.error } : {}) },
    );
    return { ok: res.ok, mode, state, receipt, ...(res.error ? { error: res.error } : {}) };
  }

  /** Evaluate and handle a runtime approval request against the YAML approval delegation policy. */
  handleApprovalRequest(missionId: string, req: HandApprovalRequest): {
    readonly outcome: ApprovalOutcome;
    readonly state: MissionControlState;
    readonly receipt: MissionControlReceipt;
  } {
    const cur = this.mustState(missionId);
    const slot = this.getSlot(cur.activeSlotId);
    const pol = this.deps.policy.approvalDelegation;

    let decision: ApprovalRuleDecision = pol.defaultAction;
    let ruleId = 'default';
    let reason = `no rule matched; default=${pol.defaultAction}`;

    // Deny rules always win (fail-closed).
    const denyMatch = pol.denyRules.find(r => r.actions.includes(req.action));
    if (denyMatch) {
      decision = 'deny';
      ruleId = denyMatch.id;
      reason = `matched deny rule '${denyMatch.id}'`;
    } else {
      const allowMatch = pol.allowRules.find(r => r.actions.includes(req.action));
      if (allowMatch) {
        if (allowMatch.requireWorkspaceScope && req.targetPath && !isInsideWorkspace(cur.workspaceRoot, req.targetPath)) {
          decision = 'escalate';
          ruleId = `${allowMatch.id}:workspace-scope-violation`;
          reason = `path '${req.targetPath}' escapes workspace root`;
        } else {
          decision = 'allow';
          ruleId = allowMatch.id;
          reason = `matched allow rule '${allowMatch.id}'`;
        }
      }
    }

    const supportsRuntimeApprovals = supportsHandCapability(slot.declaration, 'approvals.runtimeRequests');
    const handAcceptsDecision =
      decision !== 'escalate' && slot.declaration.capabilities.approvals.decisions.includes(decision);

    let deliveredToHand = false;
    if (decision !== 'escalate' && supportsRuntimeApprovals && handAcceptsDecision) {
      const resolved = this.deps.runtime.resolveApproval({
        missionId,
        slot,
        requestId: req.requestId,
        decision,
      });
      deliveredToHand = resolved.ok;
    } else if (decision !== 'escalate' && (!supportsRuntimeApprovals || !handAcceptsDecision)) {
      decision = 'escalate';
      reason = 'hand declaration lacks runtime approval capability for this decision';
    }

    const outcome: ApprovalOutcome = {
      requestId: req.requestId,
      action: req.action,
      decision,
      ruleId,
      deliveredToHand,
      reason,
    };
    const nextBase: MissionControlState = { ...cur, lastActivityMs: this.deps.now() };
    const { state, receipt } = this.appendReceipt(
      nextBase,
      decision === 'escalate' ? 'approval.escalated' : 'approval.decided',
      { ...outcome, targetPath: req.targetPath ?? null },
    );
    return { outcome, state, receipt };
  }

  private selectNextSlot(
    cur: MissionControlState,
    currentSlot: MissionExecutionSlot,
    exhausted: Readonly<Record<string, number>>,
    nowMs: number,
  ): { readonly slot: MissionExecutionSlot; readonly strategy: RotationStrategy } | null {
    const isAvailable = (s: MissionExecutionSlot): boolean => {
      if (s.slotId === currentSlot.slotId) return false;
      const blockedUntil = exhausted[s.slotId];
      return blockedUntil === undefined || nowMs >= blockedUntil;
    };

    for (const strategy of this.deps.policy.limitWindowRotation.rotationOrder) {
      let match: MissionExecutionSlot | undefined;
      if (strategy === 'same_hand_alternate_account') {
        match = this.deps.slots.find(
          s => isAvailable(s) && s.handKind === currentSlot.handKind && s.accountId !== currentSlot.accountId,
        );
      } else if (strategy === 'fallback_model_same_account') {
        match = this.deps.slots.find(
          s =>
            isAvailable(s)
            && s.handKind === currentSlot.handKind
            && s.accountId === currentSlot.accountId
            && s.modelId !== currentSlot.modelId,
        );
      } else if (strategy === 'alternate_hand_capable_resume') {
        match = this.deps.slots.find(
          s => isAvailable(s) && s.handKind !== currentSlot.handKind && supportsHandCapability(s.declaration, 'sessions.resume'),
        );
      }
      if (match) return { slot: match, strategy };
    }
    return null;
  }

  /**
   * Handle a validated HAND-CONTRACT `turn.terminal` event.
   * On `failure.class === 'usage_limit'`, rotates account/model per policy YAML and resumes with checkpoint
   * (never misclassifying usage_limit as stalled).
   */
  handleTerminalEvent(missionId: string, event: HandTerminalEvent, checkpointSummary = ''): {
    readonly action: 'completed' | 'rotated' | 'exhausted' | 'failed' | 'paused';
    readonly state: MissionControlState;
    readonly receipts: readonly MissionControlReceipt[];
    readonly rotatedToSlotId?: string;
    readonly rotationStrategy?: RotationStrategy;
  } {
    validateHandEvent(event);
    const cur = this.mustState(missionId);
    const currentSlot = this.getSlot(cur.activeSlotId);
    const nowMs = this.deps.now();

    if (event.status === 'completed') {
      const doneBase: MissionControlState = { ...cur, status: 'completed', lastActivityMs: nowMs };
      const { state, receipt } = this.appendReceipt(doneBase, 'mission.completed', {
        disposition: event.disposition,
      });
      return { action: 'completed', state, receipts: [receipt] };
    }

    if (event.status === 'interrupted' || event.status === 'cancelled') {
      const pausedBase: MissionControlState = { ...cur, status: 'paused', lastActivityMs: nowMs };
      const { state, receipt } = this.appendReceipt(pausedBase, 'mission.paused', {
        status: event.status,
        disposition: event.disposition,
      });
      return { action: 'paused', state, receipts: [receipt] };
    }

    if (event.status === 'failed' && event.failure?.class === 'usage_limit') {
      const bufferMs = this.deps.policy.limitWindowRotation.cooldownBufferSec * 1000;
      const resetMs = event.failure.resetAt ? Date.parse(event.failure.resetAt) : nowMs + 3_600_000;
      const cooldownUntil = (Number.isFinite(resetMs) ? resetMs : nowMs + 3_600_000) + bufferMs;
      const exhausted: Record<string, number> = { ...cur.exhaustedSlots, [currentSlot.slotId]: cooldownUntil };

      const withinCap = cur.rotationCount < this.deps.policy.limitWindowRotation.maxRotationsPerMission;
      const candidate = withinCap ? this.selectNextSlot(cur, currentSlot, exhausted, nowMs) : null;
      if (!candidate) {
        const exhaustedBase: MissionControlState = {
          ...cur,
          status: 'failed',
          exhaustedSlots: exhausted,
          lastActivityMs: nowMs,
        };
        const { state, receipt } = this.appendReceipt(exhaustedBase, 'mission.exhausted', {
          reason: withinCap ? 'no available non-exhausted slots' : 'max_rotations_per_mission reached',
          failureClass: 'usage_limit',
          resetAt: event.failure.resetAt ?? null,
          rotationCount: cur.rotationCount,
        });
        return { action: 'exhausted', state, receipts: [receipt] };
      }

      // Stop old slot cleanly and continue on rotated slot with portable checkpoint.
      this.deps.runtime.stop({ missionId, slot: currentSlot, reason: 'usage_limit rotation' });
      const checkpoint: MissionCheckpoint = {
        checkpointId: `chk-rot-${cur.lastSequence + 1}`,
        sequence: cur.lastSequence + 1,
        summary: checkpointSummary || `rotated after usage_limit on ${currentSlot.accountId}/${currentSlot.modelId}`,
        worktreeRef: cur.workspaceRoot,
        capturedAt: new Date(nowMs).toISOString(),
      };
      const started = this.deps.runtime.start({
        missionId,
        slot: candidate.slot,
        goal: cur.goal,
        workspaceRoot: cur.workspaceRoot,
        checkpoint,
        resumeSessionId: null,
      });

      const rotatedBase: MissionControlState = {
        ...cur,
        status: started.ok ? 'running' : 'failed',
        activeSlotId: candidate.slot.slotId,
        hostId: candidate.slot.hostId,
        accountId: candidate.slot.accountId,
        modelId: candidate.slot.modelId,
        handKind: candidate.slot.handKind,
        sessionId: started.sessionId ?? null,
        lastActivityMs: nowMs,
        rotationCount: cur.rotationCount + 1,
        wakeAttempts: 0,
        exhaustedSlots: exhausted,
        checkpoint,
      };
      const r1 = this.appendReceipt(
        rotatedBase,
        'slot.rotated',
        {
          fromSlotId: currentSlot.slotId,
          fromAccountId: currentSlot.accountId,
          fromModelId: currentSlot.modelId,
          toSlotId: candidate.slot.slotId,
          toAccountId: candidate.slot.accountId,
          toModelId: candidate.slot.modelId,
          strategy: candidate.strategy,
          failureClass: 'usage_limit',
          resetAt: event.failure.resetAt ?? null,
          checkpointId: checkpoint.checkpointId,
        },
        candidate.slot,
      );
      const r2 = this.appendReceipt(
        r1.state,
        started.ok ? 'mission.resumed' : 'mission.failed',
        started.ok
          ? { reason: 'usage_limit_rotation', sessionId: started.sessionId ?? null, checkpointId: checkpoint.checkpointId }
          : { error: started.error ?? 'rotated slot start failed' },
        candidate.slot,
      );
      return {
        action: started.ok ? 'rotated' : 'failed',
        state: r2.state,
        receipts: [r1.receipt, r2.receipt],
        rotatedToSlotId: candidate.slot.slotId,
        rotationStrategy: candidate.strategy,
      };
    }

    const failedBase: MissionControlState = { ...cur, status: 'failed', lastActivityMs: nowMs };
    const { state, receipt } = this.appendReceipt(failedBase, 'mission.failed', {
      disposition: event.disposition,
      failureClass: event.failure?.class ?? 'unknown',
      message: event.failure?.message ?? '',
    });
    return { action: 'failed', state, receipts: [receipt] };
  }

  /** Detect stalled running mission and wake via capability (`turns.steer` -> steer, else wake) or escalate after cap. */
  checkStallAndWake(missionId: string, prompt = 'continue mission from last checkpoint'): {
    readonly action: 'healthy' | 'not-running' | 'woke' | 'escalated';
    readonly mode?: 'steer' | 'wake';
    readonly backoffSec?: number;
    readonly state: MissionControlState;
    readonly receipt?: MissionControlReceipt;
  } {
    const cur = this.mustState(missionId);
    if (cur.status !== 'running') {
      return { action: 'not-running', state: cur };
    }
    const nowMs = this.deps.now();
    const idleMs = nowMs - cur.lastActivityMs;
    const thresholdMs = this.deps.policy.stallRecovery.stallThresholdSec * 1000;
    if (idleMs < thresholdMs) {
      return { action: 'healthy', state: cur };
    }

    if (cur.wakeAttempts >= this.deps.policy.stallRecovery.maxWakeAttempts) {
      const escBase: MissionControlState = { ...cur, status: 'escalated' };
      const { state, receipt } = this.appendReceipt(escBase, 'mission.stall_escalated', {
        idleSec: Math.round(idleMs / 1000),
        wakeAttempts: cur.wakeAttempts,
        escalation: this.deps.policy.stallRecovery.escalationAfterMaxWakes,
      });
      return { action: 'escalated', state, receipt };
    }

    const slot = this.getSlot(cur.activeSlotId);
    const canSteer = supportsHandCapability(slot.declaration, 'turns.steer') && typeof this.deps.runtime.steer === 'function';
    const mode: 'steer' | 'wake' = canSteer ? 'steer' : 'wake';
    const res = canSteer
      ? this.deps.runtime.steer!({ missionId, slot, prompt })
      : this.deps.runtime.wake({ missionId, slot, prompt });

    const backoffs = this.deps.policy.stallRecovery.wakeBackoffSec;
    const backoffSec = backoffs[Math.min(cur.wakeAttempts, backoffs.length - 1)]!;
    const nextBase: MissionControlState = {
      ...cur,
      wakeAttempts: cur.wakeAttempts + 1,
      lastActivityMs: nowMs,
    };
    const { state, receipt } = this.appendReceipt(nextBase, 'mission.woke', {
      attempt: nextBase.wakeAttempts,
      idleSec: Math.round(idleMs / 1000),
      mode,
      backoffSec,
      ok: res.ok,
      ...(res.error ? { error: res.error } : {}),
    });
    return { action: 'woke', mode, backoffSec, state, receipt };
  }

  /** Migrate a mission to a target remote host slot while preserving contiguous 1..N receipt sequences. */
  migrateHost(missionId: string, targetSlotId: string, summary = ''): {
    readonly ok: boolean;
    readonly state: MissionControlState;
    readonly receipts: readonly MissionControlReceipt[];
    readonly error?: string;
  } {
    const cur = this.mustState(missionId);
    const sourceSlot = this.getSlot(cur.activeSlotId);
    const targetSlot = this.getSlot(targetSlotId);
    if (targetSlot.hostId === sourceSlot.hostId) {
      throw new Error(`target slot '${targetSlotId}' is on the same host '${sourceSlot.hostId}'`);
    }

    const t0 = this.deps.now();
    const checkpoint: MissionCheckpoint = {
      checkpointId: `chk-mig-${cur.lastSequence + 1}`,
      sequence: cur.lastSequence + 1,
      summary: summary || `migrating ${sourceSlot.hostId} -> ${targetSlot.hostId}`,
      worktreeRef: cur.workspaceRoot,
      capturedAt: new Date(t0).toISOString(),
    };

    this.deps.runtime.stop({ missionId, slot: sourceSlot, reason: `host migration to ${targetSlot.hostId}` });
    const started = this.deps.runtime.start({
      missionId,
      slot: targetSlot,
      goal: cur.goal,
      workspaceRoot: cur.workspaceRoot,
      checkpoint,
      resumeSessionId: null,
    });
    const handoffGapSec = Math.round((this.deps.now() - t0) / 1000);

    if (!started.ok) {
      const failBase: MissionControlState = {
        ...cur,
        status: 'paused',
        checkpoint,
        lastActivityMs: this.deps.now(),
      };
      const { state, receipt } = this.appendReceipt(
        failBase,
        'host.migration_failed',
        {
          fromHostId: sourceSlot.hostId,
          toHostId: targetSlot.hostId,
          targetSlotId: targetSlot.slotId,
          checkpointId: checkpoint.checkpointId,
          error: started.error ?? 'target host start failed',
        },
        sourceSlot,
      );
      return { ok: false, state, receipts: [receipt], error: started.error ?? 'target host start failed' };
    }

    const migratedBase: MissionControlState = {
      ...cur,
      status: 'running',
      activeSlotId: targetSlot.slotId,
      hostId: targetSlot.hostId,
      accountId: targetSlot.accountId,
      modelId: targetSlot.modelId,
      handKind: targetSlot.handKind,
      sessionId: started.sessionId ?? null,
      lastActivityMs: this.deps.now(),
      wakeAttempts: 0,
      checkpoint,
    };
    const r1 = this.appendReceipt(
      migratedBase,
      'host.migrated',
      {
        fromHostId: sourceSlot.hostId,
        toHostId: targetSlot.hostId,
        fromSlotId: sourceSlot.slotId,
        toSlotId: targetSlot.slotId,
        checkpointId: checkpoint.checkpointId,
        handoffGapSec,
        withinHandoffBudget: handoffGapSec <= this.deps.policy.hostMigration.maxHandoffGapSec,
      },
      targetSlot,
    );
    const r2 = this.appendReceipt(
      r1.state,
      'mission.resumed',
      {
        reason: 'host_migration',
        hostId: targetSlot.hostId,
        sessionId: started.sessionId ?? null,
        checkpointId: checkpoint.checkpointId,
      },
      targetSlot,
    );
    return { ok: true, state: r2.state, receipts: [r1.receipt, r2.receipt] };
  }
}
