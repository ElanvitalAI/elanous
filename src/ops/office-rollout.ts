// OFFICE-ROLLOUT-RETRY-FROM-STAGE (0.4.24 P0) — bulk office rollout execution and idempotent retry-from-stage.
// Observation: debug.log('ops.office-rollout', ...) + durable per-PC stage receipts and single-flight run lock.
// Basis: graphs/policies/office-rollout.yaml overlaid with ops-values ledger (withOpsValues); no fallback numbers in code.
// Recovery: failed PCs resume from their failed or half-done stage; exhausting retry_budget_per_pc emits one needs-human card.
import { constants, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../debug/log.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { withOpsValues } from '../kit/ops-values/live.js';

export const OFFICE_ROLLOUT_POLICY_FILE = 'office-rollout.yaml';
export const OFFICE_ROLLOUT_STAGES = ['install', 'doctor', 'code'] as const;
export type OfficeRolloutStage = (typeof OFFICE_ROLLOUT_STAGES)[number];

export interface OfficeRolloutPolicy {
  readonly version: 1;
  readonly stages: readonly OfficeRolloutStage[];
  readonly retryBudgetPerPc: number;
}

export interface StageReceipt {
  readonly stage: OfficeRolloutStage;
  readonly status: 'completed' | 'skipped-already-redeemed';
  readonly completedAt: string;
  readonly runId: string;
  readonly detail?: string;
}

export interface PcRolloutState {
  pcId: string;
  status: 'pending' | 'succeeded' | 'failed' | 'needs-human';
  retriesUsed: number;
  failedStage: OfficeRolloutStage | null;
  inProgressStage: OfficeRolloutStage | null;
  lastReason: string | null;
  receipts: Partial<Record<OfficeRolloutStage, StageReceipt>>;
  updatedAt: string;
}

export interface NeedsHumanRetryCard {
  readonly id: string;
  readonly kind: 'retry-budget-exhausted';
  readonly status: 'needs-human';
  readonly rolloutId: string;
  readonly pcId: string;
  readonly failedStage: OfficeRolloutStage;
  readonly retriesUsed: number;
  readonly retryBudget: number;
  readonly lastReason: string;
  readonly title: string;
  readonly humanAction: string;
  readonly createdAt: string;
}

export interface OfficeRolloutLedger {
  readonly schemaVersion: 1;
  readonly rolloutId: string;
  lastRunId: string | null;
  pcs: Record<string, PcRolloutState>;
  cards: Record<string, NeedsHumanRetryCard>;
  readonly createdAt: string;
  updatedAt: string;
}

export type StageProbeResult = 'completed' | 'half-done' | 'already-redeemed' | 'pending' | null | undefined;

export type StageOutcome =
  | { readonly ok: true; readonly detail?: string; readonly skippedReason?: 'already-redeemed' }
  | { readonly ok: false; readonly reason: string; readonly halfDone?: boolean; readonly alreadyRedeemed?: boolean };

export interface OfficeRolloutRunner {
  runStage: (pcId: string, stage: OfficeRolloutStage) => Promise<StageOutcome> | StageOutcome;
  probeStage?: (pcId: string, stage: OfficeRolloutStage) => Promise<StageProbeResult> | StageProbeResult;
}

/** Boundary for the concrete PC device transport used by the operational rollout path. */
export interface OfficeRolloutPcAdapter {
  runStage: (pcId: string, stage: OfficeRolloutStage) => Promise<unknown> | unknown;
  probeStage?: (pcId: string, stage: OfficeRolloutStage) => Promise<StageProbeResult> | StageProbeResult;
}

export function createOfficeRolloutRunner(device: OfficeRolloutPcAdapter): OfficeRolloutRunner {
  return {
    runStage: (pcId, stage) => device.runStage(pcId, stage) as Promise<StageOutcome> | StageOutcome,
    ...(device.probeStage ? { probeStage: device.probeStage } : {}),
  };
}

function resolveOfficeRolloutRunner(input: { runner?: OfficeRolloutRunner; device?: OfficeRolloutPcAdapter }): OfficeRolloutRunner {
  if (input.runner && input.device) throw new Error('office-rollout: provide runner or device, not both');
  if (input.runner) return input.runner;
  if (input.device) return createOfficeRolloutRunner(input.device);
  throw new Error('office-rollout: a PC device adapter is required');
}

export interface OfficeRolloutPolicyOptions {
  readonly stateRoot?: string;
  readonly repoRoot?: string;
  readonly registryPath?: string;
}

export interface ResumedPcRecord {
  readonly pcId: string;
  readonly stage: OfficeRolloutStage;
  readonly halfDone: boolean;
  readonly outcome: 'succeeded' | 'failed' | 'needs-human';
}

export interface StageExecutionRecord {
  readonly pcId: string;
  readonly stage: OfficeRolloutStage;
  readonly outcome: 'completed' | 'skipped-already-redeemed' | 'failed' | 'half-done';
}

export interface OfficeRolloutResult {
  readonly ok: boolean;
  readonly refused?: 'run-already-live' | 'rollout-already-exists';
  readonly activeRunId?: string;
  readonly rolloutId: string;
  readonly runId: string;
  readonly targetedPcs: readonly string[];
  readonly skippedSucceededPcs: readonly string[];
  readonly resumedFromStage: readonly ResumedPcRecord[];
  readonly successfulStagesRerun: number;
  readonly stagesExecuted: readonly StageExecutionRecord[];
  readonly exhaustedCards: readonly NeedsHumanRetryCard[];
  readonly newlyExhaustedCards: readonly NeedsHumanRetryCard[];
  readonly ledger: OfficeRolloutLedger | null;
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const activeLocks = new Set<string>();

function validateId(id: string, kind: 'rolloutId' | 'pcId'): string {
  if (!SAFE_ID.test(id)) throw new Error(`office-rollout: invalid ${kind} "${id}"`);
  return id;
}

function repoRootDefault(): string {
  return resolve(import.meta.dir, '../..');
}

function isObj(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Load and validate office-rollout.yaml overlaid with the ops-values ledger. Throws on missing or malformed policy. */
export function loadOfficeRolloutPolicy(opts: OfficeRolloutPolicyOptions = {}): OfficeRolloutPolicy {
  const root = opts.repoRoot ?? repoRootDefault();
  const policyPath = join(root, 'graphs', 'policies', OFFICE_ROLLOUT_POLICY_FILE);
  const raw = parse(readFileSync(policyPath, 'utf8')) as unknown;
  const overlaid = withOpsValues(OFFICE_ROLLOUT_POLICY_FILE, raw, {
    ...(opts.stateRoot ? { stateRoot: opts.stateRoot } : {}),
    ...(opts.registryPath ? { registryPath: opts.registryPath } : {}),
  });
  if (!isObj(overlaid)) throw new Error(`${OFFICE_ROLLOUT_POLICY_FILE}: root must be a mapping`);
  if (overlaid.version !== 1) throw new Error(`${OFFICE_ROLLOUT_POLICY_FILE}.version: must be 1`);
  if (!Array.isArray(overlaid.stages) || overlaid.stages.length !== OFFICE_ROLLOUT_STAGES.length
    || overlaid.stages.some((stage, index) => stage !== OFFICE_ROLLOUT_STAGES[index])) {
    throw new Error(`${OFFICE_ROLLOUT_POLICY_FILE}.stages: must be [${OFFICE_ROLLOUT_STAGES.join(', ')}]`);
  }
  const budget = overlaid.retry_budget_per_pc;
  if (typeof budget !== 'number' || !Number.isSafeInteger(budget) || budget < 1) {
    throw new Error(`${OFFICE_ROLLOUT_POLICY_FILE}.retry_budget_per_pc: must be a positive integer`);
  }
  return {
    version: 1,
    stages: [...OFFICE_ROLLOUT_STAGES],
    retryBudgetPerPc: budget,
  };
}

export function officeRolloutDir(stateRoot?: string): string {
  return join(stateRoot ?? effectiveInstanceRoot(), 'office-rollout');
}

export function officeRolloutLedgerPath(rolloutId: string, stateRoot?: string): string {
  return join(officeRolloutDir(stateRoot), `${validateId(rolloutId, 'rolloutId')}.json`);
}

export function officeRolloutLockPath(rolloutId: string, stateRoot?: string): string {
  return join(officeRolloutDir(stateRoot), `${validateId(rolloutId, 'rolloutId')}.lock`);
}

export function readOfficeRollout(rolloutId: string, stateRoot?: string): OfficeRolloutLedger | null {
  const path = officeRolloutLedgerPath(rolloutId, stateRoot);
  if (!existsSync(path)) return null;
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as OfficeRolloutLedger;
  if (!isObj(parsed) || parsed.schemaVersion !== 1 || parsed.rolloutId !== rolloutId || !isObj(parsed.pcs) || !isObj(parsed.cards)) {
    throw new Error(`office-rollout: malformed ledger at ${path}`);
  }
  return parsed;
}

export function saveOfficeRolloutState(ledger: OfficeRolloutLedger, stateRoot?: string): void {
  const dir = officeRolloutDir(stateRoot);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = officeRolloutLedgerPath(ledger.rolloutId, stateRoot);
  const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(ledger, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, target);
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

interface LockInfo { readonly runId: string; readonly pid: number; readonly startedAt: string }

function tryAcquireRunLock(lockPath: string, runId: string, nowIso: string): { acquired: true } | { acquired: false; activeRunId: string } {
  if (activeLocks.has(lockPath)) {
    try {
      const existing = JSON.parse(readFileSync(lockPath, 'utf8')) as Partial<LockInfo>;
      return { acquired: false, activeRunId: typeof existing.runId === 'string' ? existing.runId : 'live' };
    } catch {
      return { acquired: false, activeRunId: 'live' };
    }
  }
  mkdirSync(join(lockPath, '..'), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lockPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
      try {
        const payload = Buffer.from(`${JSON.stringify({ runId, pid: process.pid, startedAt: nowIso })}\n`);
        let offset = 0;
        while (offset < payload.length) offset += writeSync(fd, payload, offset, payload.length - offset);
      } finally {
        closeSync(fd);
      }
      activeLocks.add(lockPath);
      return { acquired: true };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      let existing: Partial<LockInfo> | null = null;
      try {
        existing = JSON.parse(readFileSync(lockPath, 'utf8')) as Partial<LockInfo>;
      } catch {
        return { acquired: false, activeRunId: 'live' };
      }
      const pid = typeof existing.pid === 'number' ? existing.pid : -1;
      const activeRunId = typeof existing.runId === 'string' ? existing.runId : 'live';
      if (pid === process.pid || isProcessAlive(pid)) {
        return { acquired: false, activeRunId };
      }
      try {
        unlinkSync(lockPath);
      } catch {
        return { acquired: false, activeRunId };
      }
    }
  }
  return { acquired: false, activeRunId: 'live' };
}

function releaseRunLock(lockPath: string): void {
  activeLocks.delete(lockPath);
  try {
    unlinkSync(lockPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

function isReceiptComplete(receipt: StageReceipt | undefined): boolean {
  return receipt?.status === 'completed' || receipt?.status === 'skipped-already-redeemed';
}

/** Determine which stage a PC should resume from based on durable stage receipts and half-done detection. */
export async function detectResumeStage(
  pc: PcRolloutState,
  policy: OfficeRolloutPolicy,
  probeStage?: OfficeRolloutRunner['probeStage'],
): Promise<{ readonly stage: OfficeRolloutStage; readonly halfDone: boolean } | null> {
  for (let i = 0; i < policy.stages.length; i++) {
    const stage = policy.stages[i]!;
    const probed = probeStage ? await probeStage(pc.pcId, stage) : null;
    const hasReceipt = isReceiptComplete(pc.receipts[stage]);
    if (probed === 'half-done' || (pc.inProgressStage === stage && !hasReceipt)) {
      for (let j = i; j < policy.stages.length; j++) {
        delete pc.receipts[policy.stages[j]!];
      }
      return { stage, halfDone: true };
    }
    if (!hasReceipt) {
      return { stage, halfDone: false };
    }
  }
  return null;
}

function buildNeedsHumanCard(
  rolloutId: string,
  pc: PcRolloutState,
  failedStage: OfficeRolloutStage,
  retryBudget: number,
  reason: string,
  createdAt: string,
): NeedsHumanRetryCard {
  return {
    id: `office-rollout:${rolloutId}:${pc.pcId}:retry-budget-exhausted`,
    kind: 'retry-budget-exhausted',
    status: 'needs-human',
    rolloutId,
    pcId: pc.pcId,
    failedStage,
    retriesUsed: pc.retriesUsed,
    retryBudget,
    lastReason: reason,
    title: `Retry budget exhausted on ${pc.pcId} at stage ${failedStage}`,
    humanAction: `Inspect ${pc.pcId} (${failedStage}: ${reason}) and resolve manually before resuming rollout.`,
    createdAt,
  };
}

export function formatRetryBudgetExhaustedCard(card: NeedsHumanRetryCard): string {
  return [
    `[NEEDS-HUMAN] ${card.title}`,
    `Card: ${card.kind} (${card.id})`,
    `PC: ${card.pcId} | Failed stage: ${card.failedStage} | Retries: ${card.retriesUsed}/${card.retryBudget}`,
    `Last reason: ${card.lastReason}`,
    `Action: ${card.humanAction}`,
  ].join('\n');
}

function makeInitialPcState(pcId: string, nowIso: string): PcRolloutState {
  return {
    pcId: validateId(pcId, 'pcId'),
    status: 'pending',
    retriesUsed: 0,
    failedStage: null,
    inProgressStage: null,
    lastReason: null,
    receipts: {},
    updatedAt: nowIso,
  };
}

async function runStageSafe(
  runner: OfficeRolloutRunner,
  pcId: string,
  stage: OfficeRolloutStage,
): Promise<StageOutcome> {
  try {
    const outcome: unknown = await runner.runStage(pcId, stage);
    if (!isObj(outcome) || (outcome.ok !== true && outcome.ok !== false)
      || (outcome.ok === false && (typeof outcome.reason !== 'string' || !outcome.reason.trim()))
      || (outcome.ok === true && outcome.detail !== undefined && typeof outcome.detail !== 'string')
      || (outcome.ok === true && outcome.skippedReason !== undefined && outcome.skippedReason !== 'already-redeemed')
      || (outcome.ok === false && outcome.halfDone !== undefined && typeof outcome.halfDone !== 'boolean')
      || (outcome.ok === false && outcome.alreadyRedeemed !== undefined && typeof outcome.alreadyRedeemed !== 'boolean')) {
      return { ok: false, reason: 'Invalid device stage outcome', halfDone: true };
    }
    return outcome as StageOutcome;
  } catch (error) {
    const err = error as Error & { code?: string };
    const message = err?.message ? String(err.message) : String(error);
    return {
      ok: false,
      reason: message,
      ...(err?.code === 'already-redeemed' ? { alreadyRedeemed: true } : {}),
    };
  }
}

function recordStageReceipt(
  ledger: OfficeRolloutLedger,
  pc: PcRolloutState,
  stage: OfficeRolloutStage,
  status: StageReceipt['status'],
  runId: string,
  now: () => Date,
  stateRoot: string | undefined,
  stagesExecuted: StageExecutionRecord[],
  detail?: string,
): void {
  const doneAt = now().toISOString();
  pc.receipts[stage] = { stage, status, completedAt: doneAt, runId, ...(detail ? { detail } : {}) };
  pc.inProgressStage = null;
  pc.updatedAt = doneAt;
  ledger.updatedAt = doneAt;
  stagesExecuted.push({ pcId: pc.pcId, stage, outcome: status === 'skipped-already-redeemed' ? 'skipped-already-redeemed' : 'completed' });
  debug.log('ops.office-rollout', status === 'skipped-already-redeemed' ? 'stage-skipped-already-redeemed' : 'stage-completed', {
    rolloutId: ledger.rolloutId, runId, pcId: pc.pcId, stage,
  });
  saveOfficeRolloutState(ledger, stateRoot);
}

async function executePcStages(opts: {
  ledger: OfficeRolloutLedger;
  pc: PcRolloutState;
  startStage: OfficeRolloutStage;
  policy: OfficeRolloutPolicy;
  runner: OfficeRolloutRunner;
  runId: string;
  isRetry: boolean;
  stateRoot?: string;
  now: () => Date;
  stagesExecuted: StageExecutionRecord[];
  newlyExhaustedCards: NeedsHumanRetryCard[];
  countSuccessfulRerun: () => void;
}): Promise<'succeeded' | 'failed' | 'needs-human'> {
  const { ledger, pc, startStage, policy, runner, runId, isRetry, stateRoot, now, stagesExecuted, newlyExhaustedCards, countSuccessfulRerun } = opts;
  const startIdx = policy.stages.indexOf(startStage);

  for (let i = 0; i < policy.stages.length; i++) {
    const stage = policy.stages[i]!;
    if (i < startIdx || isReceiptComplete(pc.receipts[stage])) {
      debug.log('ops.office-rollout', 'stage-skipped-receipt', { rolloutId: ledger.rolloutId, runId, pcId: pc.pcId, stage });
      continue;
    }
    const recoveringInterruptedStage = pc.inProgressStage === stage;
    const stamp = now().toISOString();
    pc.inProgressStage = stage;
    pc.updatedAt = stamp;
    ledger.updatedAt = stamp;
    saveOfficeRolloutState(ledger, stateRoot);

    let probed: StageProbeResult;
    let probeFailed = false;
    try {
      probed = runner.probeStage ? await runner.probeStage(pc.pcId, stage) : null;
    } catch {
      probed = null;
      probeFailed = true;
    }
    if (stage === 'code' && probed === 'already-redeemed') {
      recordStageReceipt(ledger, pc, stage, 'skipped-already-redeemed', runId, now, stateRoot, stagesExecuted, 'code already redeemed');
      continue;
    }

    if (isReceiptComplete(pc.receipts[stage])) countSuccessfulRerun();
    const unknownProbe = probed !== 'pending' && probed !== 'completed' && probed !== 'already-redeemed' && probed !== 'half-done';
    const notAsked = probeFailed || (unknownProbe && (recoveringInterruptedStage || runner.probeStage !== undefined));
    const outcome: StageOutcome = notAsked
      ? { ok: false, reason: probeFailed ? 'device probe failed' : 'stage state unknown', halfDone: recoveringInterruptedStage }
      : probed === 'completed' && recoveringInterruptedStage
        ? { ok: true }
        : await runStageSafe(runner, pc.pcId, stage);
    const doneAt = now().toISOString();

    if (stage === 'code' && ((outcome.ok && outcome.skippedReason === 'already-redeemed') || (!outcome.ok && outcome.alreadyRedeemed))) {
      const detail = outcome.ok ? 'code already redeemed' : outcome.reason;
      recordStageReceipt(ledger, pc, stage, 'skipped-already-redeemed', runId, now, stateRoot, stagesExecuted, detail);
      continue;
    }

    if (outcome.ok) {
      recordStageReceipt(ledger, pc, stage, 'completed', runId, now, stateRoot, stagesExecuted, outcome.detail);
      continue;
    }

    pc.inProgressStage = outcome.halfDone ? stage : null;
    pc.failedStage = stage;
    pc.lastReason = outcome.reason;
    pc.updatedAt = doneAt;
    ledger.updatedAt = doneAt;
    stagesExecuted.push({ pcId: pc.pcId, stage, outcome: outcome.halfDone && outcome.reason !== 'Invalid device stage outcome' ? 'half-done' : 'failed' });
    debug.log('ops.office-rollout', 'stage-failed', {
      rolloutId: ledger.rolloutId, runId, pcId: pc.pcId, stage, reason: outcome.reason, halfDone: Boolean(outcome.halfDone),
    });

    // The device could not be asked, so nothing was tried on it: this attempt does not count, and the next one starts afresh.
    if (isRetry && notAsked) pc.retriesUsed = Math.max(0, pc.retriesUsed - 1);
    if (isRetry && !notAsked && pc.retriesUsed >= policy.retryBudgetPerPc) {
      pc.status = 'needs-human';
      const hadCard = Boolean(ledger.cards[pc.pcId]);
      const card = buildNeedsHumanCard(ledger.rolloutId, pc, stage, policy.retryBudgetPerPc, outcome.reason, doneAt);
      ledger.cards[pc.pcId] = card;
      if (!hadCard) newlyExhaustedCards.push(card);
      debug.log('ops.office-rollout', 'retry-budget-exhausted', {
        rolloutId: ledger.rolloutId, runId, pcId: pc.pcId, stage, retriesUsed: pc.retriesUsed, retryBudget: policy.retryBudgetPerPc, reason: outcome.reason,
      });
    } else {
      pc.status = 'failed';
    }
    saveOfficeRolloutState(ledger, stateRoot);
    return pc.status;
  }

  const doneAt = now().toISOString();
  pc.status = 'succeeded';
  pc.failedStage = null;
  pc.inProgressStage = null;
  pc.lastReason = null;
  pc.updatedAt = doneAt;
  ledger.updatedAt = doneAt;
  saveOfficeRolloutState(ledger, stateRoot);
  return 'succeeded';
}

export interface RunOfficeRolloutInput extends OfficeRolloutPolicyOptions {
  readonly rolloutId: string;
  readonly pcIds: readonly string[];
  readonly runner?: OfficeRolloutRunner;
  readonly device?: OfficeRolloutPcAdapter;
  readonly runId?: string;
  readonly now?: () => Date;
}

/** Execute an initial bulk office rollout across all listed PCs, writing durable per-stage receipts. */
export async function runOfficeRollout(input: RunOfficeRolloutInput): Promise<OfficeRolloutResult> {
  const rolloutId = validateId(input.rolloutId, 'rolloutId');
  const runId = input.runId ?? randomUUID();
  const now = input.now ?? (() => new Date());
  const runner = resolveOfficeRolloutRunner(input);
  const policy = loadOfficeRolloutPolicy(input);
  const existing = readOfficeRollout(rolloutId, input.stateRoot);
  if (existing) {
    return {
      ok: false,
      refused: 'rollout-already-exists',
      rolloutId,
      runId,
      targetedPcs: [],
      skippedSucceededPcs: [],
      resumedFromStage: [],
      successfulStagesRerun: 0,
      stagesExecuted: [],
      exhaustedCards: Object.values(existing.cards),
      newlyExhaustedCards: [],
      ledger: existing,
    };
  }

  const lockPath = officeRolloutLockPath(rolloutId, input.stateRoot);
  const lock = tryAcquireRunLock(lockPath, runId, now().toISOString());
  if (!lock.acquired) {
    debug.log('ops.office-rollout', 'run-refused-live', { rolloutId, runId, activeRunId: lock.activeRunId });
    return {
      ok: false,
      refused: 'run-already-live',
      activeRunId: lock.activeRunId,
      rolloutId,
      runId,
      targetedPcs: [],
      skippedSucceededPcs: [],
      resumedFromStage: [],
      successfulStagesRerun: 0,
      stagesExecuted: [],
      exhaustedCards: [],
      newlyExhaustedCards: [],
      ledger: null,
    };
  }

  try {
    const concurrent = readOfficeRollout(rolloutId, input.stateRoot);
    if (concurrent) {
      return {
        ok: false,
        refused: 'rollout-already-exists',
        rolloutId,
        runId,
        targetedPcs: [],
        skippedSucceededPcs: [],
        resumedFromStage: [],
        successfulStagesRerun: 0,
        stagesExecuted: [],
        exhaustedCards: Object.values(concurrent.cards),
        newlyExhaustedCards: [],
        ledger: concurrent,
      };
    }
    const startedAt = now().toISOString();
    const pcs: Record<string, PcRolloutState> = {};
    for (const rawPcId of input.pcIds) {
      const pcId = validateId(rawPcId, 'pcId');
      pcs[pcId] = makeInitialPcState(pcId, startedAt);
    }
    const ledger: OfficeRolloutLedger = {
      schemaVersion: 1,
      rolloutId,
      lastRunId: runId,
      pcs,
      cards: {},
      createdAt: startedAt,
      updatedAt: startedAt,
    };
    saveOfficeRolloutState(ledger, input.stateRoot);
    debug.log('ops.office-rollout', 'rollout-started', { rolloutId, runId, pcCount: Object.keys(pcs).length });

    const stagesExecuted: StageExecutionRecord[] = [];
    const newlyExhaustedCards: NeedsHumanRetryCard[] = [];
    let successfulStagesRerun = 0;

    for (const pc of Object.values(ledger.pcs)) {
      await executePcStages({
        ledger,
        pc,
        startStage: policy.stages[0]!,
        policy,
        runner,
        runId,
        isRetry: false,
        stateRoot: input.stateRoot,
        now,
        stagesExecuted,
        newlyExhaustedCards,
        countSuccessfulRerun: () => { successfulStagesRerun++; },
      });
    }

    return {
      ok: true,
      rolloutId,
      runId,
      targetedPcs: Object.keys(ledger.pcs),
      skippedSucceededPcs: [],
      resumedFromStage: [],
      successfulStagesRerun,
      stagesExecuted,
      exhaustedCards: Object.values(ledger.cards),
      newlyExhaustedCards,
      ledger,
    };
  } finally {
    releaseRunLock(lockPath);
  }
}

export interface RetryOfficeRolloutInput extends OfficeRolloutPolicyOptions {
  readonly rolloutId: string;
  readonly runner?: OfficeRolloutRunner;
  readonly device?: OfficeRolloutPcAdapter;
  readonly runId?: string;
  readonly now?: () => Date;
}

/** Retry only failed or half-done PCs from their failed stage, skipping succeeded PCs and completed stage receipts. */
export async function retryOfficeRollout(input: RetryOfficeRolloutInput): Promise<OfficeRolloutResult> {
  const rolloutId = validateId(input.rolloutId, 'rolloutId');
  const runId = input.runId ?? randomUUID();
  const now = input.now ?? (() => new Date());
  const runner = resolveOfficeRolloutRunner(input);
  const policy = loadOfficeRolloutPolicy(input);
  const lockPath = officeRolloutLockPath(rolloutId, input.stateRoot);
  const lock = tryAcquireRunLock(lockPath, runId, now().toISOString());
  if (!lock.acquired) {
    const existing = readOfficeRollout(rolloutId, input.stateRoot);
    debug.log('ops.office-rollout', 'retry-refused-live', { rolloutId, runId, activeRunId: lock.activeRunId });
    return {
      ok: false,
      refused: 'run-already-live',
      activeRunId: lock.activeRunId,
      rolloutId,
      runId,
      targetedPcs: [],
      skippedSucceededPcs: [],
      resumedFromStage: [],
      successfulStagesRerun: 0,
      stagesExecuted: [],
      exhaustedCards: Object.values(existing?.cards ?? {}),
      newlyExhaustedCards: [],
      ledger: existing,
    };
  }

  try {
    const ledger = readOfficeRollout(rolloutId, input.stateRoot);
    if (!ledger) throw new Error(`office-rollout: unknown rollout "${rolloutId}"`);
    ledger.lastRunId = runId;

    const targetedPcs: string[] = [];
    const skippedSucceededPcs: string[] = [];
    const resumedFromStage: ResumedPcRecord[] = [];
    const stagesExecuted: StageExecutionRecord[] = [];
    const newlyExhaustedCards: NeedsHumanRetryCard[] = [];
    let successfulStagesRerun = 0;

    for (const pc of Object.values(ledger.pcs)) {
      if (pc.status === 'succeeded') {
        skippedSucceededPcs.push(pc.pcId);
        continue;
      }

      let resume: Awaited<ReturnType<typeof detectResumeStage>>;
      try {
        resume = await detectResumeStage(pc, policy, runner.probeStage);
      } catch {
        pc.status = 'failed';
        pc.lastReason = 'device probe failed';
        pc.updatedAt = now().toISOString();
        saveOfficeRolloutState(ledger, input.stateRoot);
        continue;
      }
      if (!resume) {
        pc.status = 'succeeded';
        pc.failedStage = null;
        pc.inProgressStage = null;
        pc.lastReason = null;
        pc.updatedAt = now().toISOString();
        saveOfficeRolloutState(ledger, input.stateRoot);
        skippedSucceededPcs.push(pc.pcId);
        continue;
      }

      if (pc.status === 'needs-human' || pc.retriesUsed >= policy.retryBudgetPerPc) {
        pc.status = 'needs-human';
        const hadCard = Boolean(ledger.cards[pc.pcId]);
        if (!hadCard) {
          const card = buildNeedsHumanCard(
            rolloutId,
            pc,
            resume.stage,
            policy.retryBudgetPerPc,
            pc.lastReason ?? `failed at ${resume.stage}`,
            now().toISOString(),
          );
          ledger.cards[pc.pcId] = card;
          newlyExhaustedCards.push(card);
          saveOfficeRolloutState(ledger, input.stateRoot);
        }
        continue;
      }

      if (resume.halfDone) {
        debug.log('ops.office-rollout', 'stage-half-done-detected', { rolloutId, runId, pcId: pc.pcId, stage: resume.stage });
      }

      targetedPcs.push(pc.pcId);
      pc.retriesUsed += 1;
      const outcome = await executePcStages({
        ledger,
        pc,
        startStage: resume.stage,
        policy,
        runner,
        runId,
        isRetry: true,
        stateRoot: input.stateRoot,
        now,
        stagesExecuted,
        newlyExhaustedCards,
        countSuccessfulRerun: () => { successfulStagesRerun++; },
      });

      resumedFromStage.push({
        pcId: pc.pcId,
        stage: resume.stage,
        halfDone: resume.halfDone,
        outcome,
      });
    }

    return {
      ok: true,
      rolloutId,
      runId,
      targetedPcs,
      skippedSucceededPcs,
      resumedFromStage,
      successfulStagesRerun,
      stagesExecuted,
      exhaustedCards: Object.values(ledger.cards),
      newlyExhaustedCards,
      ledger,
    };
  } finally {
    releaseRunLock(lockPath);
  }
}
