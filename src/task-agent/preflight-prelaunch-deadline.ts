// TA-PREFLIGHT-PRELAUNCH-DEADLINE (0.4.12):
// Pre-launch deadline and WorkOrder numeric budgetLimits code defaults (zero CLI options needed)
// resolving NOT_READY condition 4 when WO omits numeric caps, plus fail-closed refusal and
// durable JSONL reason ledger whenever a WO exceeds hard time/USD/grace caps.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  evaluateTaPreflight,
  taPreflightReceipt,
  type TaPreflightEvidence,
  type TaPreflightReport,
} from './ta-preflight.js';

export interface PrelaunchDeadlinePolicy {
  readonly schema: number;
  readonly policyId: string;
  readonly cellId: string;
  readonly defaultWallClockSec: number;
  readonly defaultJobDeadlineSec: number;
  readonly defaultUsdCap: number;
  readonly maxWallClockSec: number;
  readonly maxJobDeadlineSec: number;
  readonly maxUsdCap: number;
  readonly minJobGraceSec: number;
  readonly rejectOnCapExceeded: boolean;
  readonly recordRefusalLedger: boolean;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/ta-preflight-prelaunch-deadline.yaml',
);

export function loadPrelaunchDeadlinePolicy(
  policyPath = DEFAULT_POLICY_PATH,
): PrelaunchDeadlinePolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Partial<PrelaunchDeadlinePolicy> | null;
  if (!raw || typeof raw !== 'object') {
    throw new Error(`ta-preflight-prelaunch-deadline policy invalid at ${policyPath}`);
  }
  const requiredPositives: readonly (keyof PrelaunchDeadlinePolicy)[] = [
    'defaultWallClockSec',
    'defaultJobDeadlineSec',
    'defaultUsdCap',
    'maxWallClockSec',
    'maxJobDeadlineSec',
    'maxUsdCap',
    'minJobGraceSec',
  ];
  for (const key of requiredPositives) {
    const v = raw[key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
      throw new Error(`ta-preflight-prelaunch-deadline policy ${String(key)} must be positive`);
    }
  }
  return {
    schema: typeof raw.schema === 'number' ? raw.schema : 1,
    policyId:
      typeof raw.policyId === 'string' ? raw.policyId : 'ta-preflight-prelaunch-deadline',
    cellId: typeof raw.cellId === 'string' ? raw.cellId : 'TA-PREFLIGHT-PRELAUNCH-DEADLINE',
    defaultWallClockSec: Math.floor(raw.defaultWallClockSec as number),
    defaultJobDeadlineSec: Math.floor(raw.defaultJobDeadlineSec as number),
    defaultUsdCap: raw.defaultUsdCap as number,
    maxWallClockSec: Math.floor(raw.maxWallClockSec as number),
    maxJobDeadlineSec: Math.floor(raw.maxJobDeadlineSec as number),
    maxUsdCap: raw.maxUsdCap as number,
    minJobGraceSec: Math.floor(raw.minJobGraceSec as number),
    rejectOnCapExceeded: raw.rejectOnCapExceeded !== false,
    recordRefusalLedger: raw.recordRefusalLedger !== false,
  };
}

export type PrelaunchCapViolationCode =
  | 'wo_time_non_positive'
  | 'wo_time_exceeds_max'
  | 'wo_usd_non_positive'
  | 'wo_usd_exceeds_max'
  | 'job_deadline_non_positive'
  | 'job_deadline_exceeds_max'
  | 'insufficient_job_grace_margin';

export interface PrelaunchCapViolation {
  readonly code: PrelaunchCapViolationCode;
  readonly field: string;
  readonly observed: number;
  readonly limit: number;
  readonly message: string;
}

export interface PrelaunchDefaultResolution {
  readonly resolvedEvidence: TaPreflightEvidence;
  readonly appliedDefaults: readonly string[];
  readonly effectiveLimits: {
    readonly timeSec: number;
    readonly jobDeadlineSec: number;
    readonly usdCap: number;
  };
  readonly violations: readonly PrelaunchCapViolation[];
  readonly capExceeded: boolean;
}

export interface PrelaunchRefusalLedgerEntry {
  readonly schema: number;
  readonly timestampMs: number;
  readonly policyId: string;
  readonly cellId: string;
  readonly cardId: string | null;
  readonly decision: 'REFUSED';
  readonly reasonCodes: readonly string[];
  readonly violations: readonly PrelaunchCapViolation[];
  readonly effectiveLimits: {
    readonly timeSec: number;
    readonly jobDeadlineSec: number;
    readonly usdCap: number;
  };
  readonly appliedDefaults: readonly string[];
  readonly receiptSha256: string;
}

export interface PrelaunchDeadlineGateResult {
  readonly decision: 'ADMITTED' | 'REFUSED';
  readonly report: TaPreflightReport;
  readonly resolution: PrelaunchDefaultResolution;
  readonly receiptSha256: string;
  readonly refusalEntry?: PrelaunchRefusalLedgerEntry;
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * Apply code-default numeric WorkOrder budgetLimits and deadline caps when omitted,
 * and evaluate hard upper bounds + job grace margin fail-closed.
 */
export function applyPrelaunchDeadlineDefaults(
  evidence: TaPreflightEvidence,
  policy: PrelaunchDeadlinePolicy = loadPrelaunchDeadlinePolicy(),
): PrelaunchDefaultResolution {
  const appliedDefaults: string[] = [];

  const rawWoTime = evidence.workOrder?.budgetLimits?.timeSec;
  const rawWoUsd = evidence.workOrder?.budgetLimits?.usdCap;
  const rawLimWall = evidence.limits?.wallClockSec;
  const rawLimJob = evidence.limits?.jobDeadlineSec;
  const rawLimUsd = evidence.limits?.usdCap;

  const timeSec = isFiniteNum(rawWoTime)
    ? rawWoTime
    : isFiniteNum(rawLimWall)
      ? rawLimWall
      : (appliedDefaults.push('workOrder.budgetLimits.timeSec'), policy.defaultWallClockSec);

  const usdCap = isFiniteNum(rawWoUsd)
    ? rawWoUsd
    : isFiniteNum(rawLimUsd)
      ? rawLimUsd
      : (appliedDefaults.push('workOrder.budgetLimits.usdCap'), policy.defaultUsdCap);

  const wallClockSec = isFiniteNum(rawLimWall)
    ? rawLimWall
    : (appliedDefaults.push('limits.wallClockSec'), timeSec);

  const jobDeadlineSec = isFiniteNum(rawLimJob)
    ? rawLimJob
    : (appliedDefaults.push('limits.jobDeadlineSec'),
      Math.max(policy.defaultJobDeadlineSec, wallClockSec + policy.minJobGraceSec));

  const effectiveUsdLim = isFiniteNum(rawLimUsd)
    ? rawLimUsd
    : (appliedDefaults.push('limits.usdCap'), usdCap);

  const violations: PrelaunchCapViolation[] = [];
  if (timeSec <= 0) {
    violations.push({
      code: 'wo_time_non_positive',
      field: 'workOrder.budgetLimits.timeSec',
      observed: timeSec,
      limit: policy.maxWallClockSec,
      message: `WO timeSec ${timeSec} must be positive`,
    });
  } else if (timeSec > policy.maxWallClockSec) {
    violations.push({
      code: 'wo_time_exceeds_max',
      field: 'workOrder.budgetLimits.timeSec',
      observed: timeSec,
      limit: policy.maxWallClockSec,
      message: `WO timeSec ${timeSec}s exceeds maxWallClockSec ${policy.maxWallClockSec}s`,
    });
  }

  if (usdCap <= 0) {
    violations.push({
      code: 'wo_usd_non_positive',
      field: 'workOrder.budgetLimits.usdCap',
      observed: usdCap,
      limit: policy.maxUsdCap,
      message: `WO usdCap ${usdCap} must be positive`,
    });
  } else if (usdCap > policy.maxUsdCap) {
    violations.push({
      code: 'wo_usd_exceeds_max',
      field: 'workOrder.budgetLimits.usdCap',
      observed: usdCap,
      limit: policy.maxUsdCap,
      message: `WO usdCap $${usdCap} exceeds maxUsdCap $${policy.maxUsdCap}`,
    });
  }

  if (jobDeadlineSec <= 0) {
    violations.push({
      code: 'job_deadline_non_positive',
      field: 'limits.jobDeadlineSec',
      observed: jobDeadlineSec,
      limit: policy.maxJobDeadlineSec,
      message: `jobDeadlineSec ${jobDeadlineSec} must be positive`,
    });
  } else if (jobDeadlineSec > policy.maxJobDeadlineSec) {
    violations.push({
      code: 'job_deadline_exceeds_max',
      field: 'limits.jobDeadlineSec',
      observed: jobDeadlineSec,
      limit: policy.maxJobDeadlineSec,
      message: `jobDeadlineSec ${jobDeadlineSec}s exceeds maxJobDeadlineSec ${policy.maxJobDeadlineSec}s`,
    });
  }

  if (wallClockSec > 0 && jobDeadlineSec > 0 && jobDeadlineSec - wallClockSec < policy.minJobGraceSec) {
    violations.push({
      code: 'insufficient_job_grace_margin',
      field: 'limits.jobDeadlineSec',
      observed: jobDeadlineSec - wallClockSec,
      limit: policy.minJobGraceSec,
      message: `job grace margin ${jobDeadlineSec - wallClockSec}s is below minJobGraceSec ${policy.minJobGraceSec}s`,
    });
  }

  const resolvedWorkOrder = evidence.workOrder
    ? {
        ...evidence.workOrder,
        budgetLimits: { timeSec, usdCap },
      }
    : evidence.workOrder;

  const resolvedEvidence: TaPreflightEvidence = {
    ...evidence,
    ...(resolvedWorkOrder !== undefined ? { workOrder: resolvedWorkOrder } : {}),
    limits: {
      wallClockSec,
      jobDeadlineSec,
      usdCap: effectiveUsdLim,
    },
  };

  return {
    resolvedEvidence,
    appliedDefaults,
    effectiveLimits: { timeSec, jobDeadlineSec, usdCap },
    violations,
    capExceeded: violations.length > 0,
  };
}

function appendRefusalLedger(ledgerPath: string, entry: PrelaunchRefusalLedgerEntry): void {
  mkdirSync(dirname(ledgerPath), { recursive: true });
  appendFileSync(ledgerPath, JSON.stringify(entry) + '\n', 'utf8');
}

export function readPrelaunchRefusalLedger(
  ledgerPath: string,
): readonly PrelaunchRefusalLedgerEntry[] {
  if (!existsSync(ledgerPath)) return [];
  const raw = readFileSync(ledgerPath, 'utf8').trim();
  if (!raw) return [];
  return raw
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as PrelaunchRefusalLedgerEntry);
}

/**
 * Evaluate TA pre-launch deadline gate:
 * 1. Applies code defaults for omitted numeric WO budgetLimits & limits (resolving NOT_READY condition 4).
 * 2. Runs the canonical `evaluateTaPreflight` check.
 * 3. Refuses launch fail-closed if any WO cap is exceeded or if preflight is NOT_READY,
 *    recording the refusal reason entry to `ledgerPath` when configured.
 */
export function evaluatePrelaunchDeadlineGate(
  evidence: TaPreflightEvidence,
  opts?: {
    readonly policy?: PrelaunchDeadlinePolicy;
    readonly ledgerPath?: string;
    readonly nowMs?: number;
  },
): PrelaunchDeadlineGateResult {
  const policy = opts?.policy ?? loadPrelaunchDeadlinePolicy();
  const nowMs = opts?.nowMs ?? Date.now();
  const resolution = applyPrelaunchDeadlineDefaults(evidence, policy);
  const report = evaluateTaPreflight(resolution.resolvedEvidence);

  const defaultAssumed: Record<string, number> = {
    wallClockSec: resolution.effectiveLimits.timeSec,
    jobDeadlineSec: resolution.effectiveLimits.jobDeadlineSec,
    usdCap: resolution.effectiveLimits.usdCap,
  };
  const receipt = taPreflightReceipt(resolution.resolvedEvidence, report, defaultAssumed, {
    createdAt: new Date(nowMs).toISOString(),
    target: {
      ...(evidence.cardId ? { card: evidence.cardId } : {}),
      ...(evidence.workOrder?.cellId ? { cell: evidence.workOrder.cellId } : {}),
    },
  });

  const capBlocked = policy.rejectOnCapExceeded && resolution.capExceeded;
  const admitted = !capBlocked && report.overall === 'READY';

  if (admitted) {
    return {
      decision: 'ADMITTED',
      report,
      resolution,
      receiptSha256: receipt.sha256,
    };
  }

  const reasonCodes: string[] = [
    ...resolution.violations.map((v) => v.code),
    ...report.conditions
      .filter((c) => c.status !== 'PASS')
      .map((c) => `preflight_cond_${c.id}_${c.status.toLowerCase()}`),
  ];

  const refusalEntry: PrelaunchRefusalLedgerEntry = {
    schema: policy.schema,
    timestampMs: nowMs,
    policyId: policy.policyId,
    cellId: evidence.workOrder?.cellId ?? policy.cellId,
    cardId: evidence.cardId ?? null,
    decision: 'REFUSED',
    reasonCodes,
    violations: resolution.violations,
    effectiveLimits: resolution.effectiveLimits,
    appliedDefaults: resolution.appliedDefaults,
    receiptSha256: receipt.sha256,
  };

  if (policy.recordRefusalLedger && opts?.ledgerPath) {
    appendRefusalLedger(opts.ledgerPath, refusalEntry);
  }

  return {
    decision: 'REFUSED',
    report,
    resolution,
    receiptSha256: receipt.sha256,
    refusalEntry,
  };
}
