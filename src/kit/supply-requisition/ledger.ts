import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { refuseProductionLedgerWriteInTest } from '../../harness/ledger-write-guard.js';
import { acquireLockSync } from '../../storage/file-lock.js';
import type { SupplyContracts } from './contracts.js';
import type { SupplyBodyKind, SupplyCodingTier, SupplyWorkKind } from './schema.js';

export type SupplyLedgerRowKind = 'requisition' | 'receipt' | 'usage';

export interface SupplyReceipt {
  readonly receiptId: string;
  readonly requisitionId: string;
  readonly goalId: string;
  readonly workKind: SupplyWorkKind;
  readonly body: SupplyBodyKind;
  readonly brain: string;
  readonly provider: string;
  readonly brainTier: SupplyCodingTier;
  readonly estimatedCalls: number;
  readonly estimatedTokens: number;
  readonly estimatedCostUsd: number;
  readonly calibrationFactor: number;
  readonly issuedAt: string;
  readonly contractVersion: string;
}

export interface SupplyLedgerRow {
  readonly seq: number;
  readonly kind: SupplyLedgerRowKind;
  readonly at: string;
  readonly requisitionId: string;
  readonly receiptId?: string;
  readonly goalId: string;
  readonly workKind: SupplyWorkKind;
  readonly body?: SupplyBodyKind;
  readonly brain?: string;
  readonly estimatedCalls?: number;
  readonly estimatedTokens?: number;
  readonly estimatedCostUsd?: number;
  readonly actualCalls?: number;
  readonly actualTokens?: number;
  readonly actualCostUsd?: number;
  readonly callVarianceRatio?: number;
  readonly tokenVarianceRatio?: number;
  readonly costVarianceRatio?: number;
  readonly line: string;
}

export interface SupplyActualUsageInput {
  readonly receipt: SupplyReceipt;
  readonly actualCalls: number;
  readonly actualTokens: number;
  readonly actualCostUsd: number;
  readonly at?: string;
}

export interface SupplyCalibrationEstimate {
  readonly workKind: SupplyWorkKind;
  readonly sampleCount: number;
  readonly tokenFactor: number;
  readonly callFactor: number;
}

/** Resolve the JSONL path of the unified supply ledger inside a state root. */
export function supplyLedgerPath(stateRoot = elanousStateRoot()): string {
  return join(stateRoot, 'resource-ledger', 'supply-ledger.jsonl');
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

/** Format one supply ledger event as a single human- and log-readable line. */
export function formatSupplyLedgerLine(row: Omit<SupplyLedgerRow, 'line'>): string {
  if (row.kind === 'usage') {
    return `[#${row.seq}] ${row.at} usage req=${row.requisitionId} receipt=${row.receiptId ?? '-'} work=${row.workKind} est=${row.estimatedCalls ?? 0}c/${row.estimatedTokens ?? 0}t/$${row.estimatedCostUsd ?? 0} actual=${row.actualCalls ?? 0}c/${row.actualTokens ?? 0}t/$${row.actualCostUsd ?? 0} var=${row.tokenVarianceRatio ?? 1}x`;
  }
  if (row.kind === 'receipt') {
    return `[#${row.seq}] ${row.at} receipt req=${row.requisitionId} receipt=${row.receiptId ?? '-'} work=${row.workKind} body=${row.body ?? '-'} brain=${row.brain ?? '-'} est=$${row.estimatedCostUsd ?? 0}`;
  }
  return `[#${row.seq}] ${row.at} requisition req=${row.requisitionId} goal=${row.goalId} work=${row.workKind}`;
}

/** Compute variance ratios comparing actual execution telemetry against a receipt's estimate. */
export function buildSupplyUsageRow(
  seq: number,
  input: SupplyActualUsageInput,
): SupplyLedgerRow {
  const { receipt, actualCalls, actualTokens, actualCostUsd } = input;
  const at = input.at ?? new Date().toISOString();
  const callVarianceRatio = receipt.estimatedCalls > 0 ? round4(actualCalls / receipt.estimatedCalls) : 1;
  const tokenVarianceRatio = receipt.estimatedTokens > 0 ? round4(actualTokens / receipt.estimatedTokens) : 1;
  const costVarianceRatio = receipt.estimatedCostUsd > 0 ? round4(actualCostUsd / receipt.estimatedCostUsd) : 1;
  const base: Omit<SupplyLedgerRow, 'line'> = {
    seq,
    kind: 'usage',
    at,
    requisitionId: receipt.requisitionId,
    receiptId: receipt.receiptId,
    goalId: receipt.goalId,
    workKind: receipt.workKind,
    body: receipt.body,
    brain: receipt.brain,
    estimatedCalls: receipt.estimatedCalls,
    estimatedTokens: receipt.estimatedTokens,
    estimatedCostUsd: receipt.estimatedCostUsd,
    actualCalls,
    actualTokens,
    actualCostUsd,
    callVarianceRatio,
    tokenVarianceRatio,
    costVarianceRatio,
  };
  return { ...base, line: formatSupplyLedgerLine(base) };
}

/** Learn a bounded variance adjustment multiplier from historical usage rows for a workKind. */
export function computeVarianceCalibration(
  rows: readonly SupplyLedgerRow[],
  workKind: SupplyWorkKind,
  contracts?: Pick<SupplyContracts, 'calibration'>,
): SupplyCalibrationEstimate {
  const usages = rows.filter((r) => r.kind === 'usage' && r.workKind === workKind);
  const minSamples = contracts?.calibration.minSamples ?? 1;
  const minFactor = contracts?.calibration.minFactor ?? 0.5;
  const maxFactor = contracts?.calibration.maxFactor ?? 3.0;
  if (usages.length < minSamples) {
    return { workKind, sampleCount: usages.length, tokenFactor: 1, callFactor: 1 };
  }
  const avgTokenVar =
    usages.reduce((sum, r) => sum + (r.tokenVarianceRatio ?? 1), 0) / usages.length;
  const avgCallVar =
    usages.reduce((sum, r) => sum + (r.callVarianceRatio ?? 1), 0) / usages.length;
  const clamp = (v: number) => round4(Math.min(maxFactor, Math.max(minFactor, v)));
  return {
    workKind,
    sampleCount: usages.length,
    tokenFactor: clamp(avgTokenVar),
    callFactor: clamp(avgCallVar),
  };
}

/** Parse newline-delimited JSON supply ledger rows. */
export function parseSupplyLedgerJsonl(text: string): SupplyLedgerRow[] {
  const out: SupplyLedgerRow[] = [];
  for (const rawLine of text.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    out.push(JSON.parse(trimmed) as SupplyLedgerRow);
  }
  return out;
}

/** Read all supply ledger rows from disk (empty when file does not exist yet). */
export function readSupplyLedger(filePath = supplyLedgerPath()): SupplyLedgerRow[] {
  if (!existsSync(filePath)) return [];
  return parseSupplyLedgerJsonl(readFileSync(filePath, 'utf8'));
}

/** Append one supply ledger row atomically under an advisory lock. */
export function appendSupplyLedgerRow(
  filePath: string,
  build: (nextSeq: number) => Omit<SupplyLedgerRow, 'seq' | 'line'> | SupplyLedgerRow,
): SupplyLedgerRow {
  if (refuseProductionLedgerWriteInTest(dirname(filePath), 'supply-ledger')) {
    throw new Error('supply-ledger: refused test write to production ledger');
  }
  mkdirSync(dirname(filePath), { recursive: true });
  const release = acquireLockSync(`${filePath}.lock`);
  try {
    const existing = readSupplyLedger(filePath);
    const nextSeq = existing.length + 1;
    const candidate = build(nextSeq);
    const row: SupplyLedgerRow =
      'seq' in candidate && 'line' in candidate
        ? candidate
        : {
            ...candidate,
            seq: nextSeq,
            line: formatSupplyLedgerLine({ ...candidate, seq: nextSeq }),
          };
    appendFileSync(filePath, `${JSON.stringify(row)}\n`, 'utf8');
    return row;
  } finally {
    release();
  }
}

/** Append a measured usage/variance row for an issued receipt into the unified supply ledger. */
export function recordSupplyUsage(
  filePath: string,
  input: SupplyActualUsageInput,
): SupplyLedgerRow {
  return appendSupplyLedgerRow(filePath, (nextSeq) => buildSupplyUsageRow(nextSeq, input));
}
