// COST-OPTIMIZER-PROOF (0.4.9 P1):
// Measures 7-day subscription-first routing impact from fuel/spend ledger entries on matched
// workloads: paid credit spend before vs after (USD), subscription window utilization (%),
// a structured Markdown comparison table, an English homepage value-proposition draft
// (with pricing private & publication gated behind explicit approval), and a cryptographic receipt.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

export type RoutingMode = 'api-only' | 'subscription-first';

export interface FuelSpendLedgerRow {
  readonly ts: string;
  readonly runId: string;
  readonly workloadKey: string;
  readonly routingMode: RoutingMode;
  readonly paidCreditUsd: number;
  readonly subscriptionUsedUnits: number;
  readonly subscriptionCapUnits: number;
}

export interface CostOptimizerProofInput {
  readonly rows: readonly FuelSpendLedgerRow[];
  readonly windowDays: number;
  readonly sourceCommand: string;
  readonly now?: Date;
}

export interface CostOptimizerProofReport {
  readonly status: 'proven' | 'insufficient-evidence';
  readonly publicationStatus: 'draft-awaiting-approval';
  readonly pricingDisclosed: false;
  readonly windowDays: number;
  readonly matchedWorkloads: number;
  readonly beforePaidCreditUsd: number;
  readonly afterPaidCreditUsd: number;
  readonly savedUsd: number;
  readonly savedPct: number;
  readonly beforeSubscriptionUtilizationPct: number;
  readonly afterSubscriptionUtilizationPct: number;
  readonly sourceCommand: string;
  readonly receiptSha256: string;
  readonly markdownTable: string;
  readonly homepageDraftEn: string;
}

const MS_PER_DAY = 86_400_000; // 출처: ISO calendar day in milliseconds

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** Load fuel/spend ledger JSONL entries from disk, ignoring blank or malformed lines. */
export function loadFuelSpendLedger(filePath: string): FuelSpendLedgerRow[] {
  if (!existsSync(filePath)) return [];
  const rows: FuelSpendLedgerRow[] = [];
  for (const line of readFileSync(filePath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as Partial<FuelSpendLedgerRow>;
      if (
        typeof parsed.ts === 'string' &&
        typeof parsed.runId === 'string' &&
        typeof parsed.workloadKey === 'string' &&
        (parsed.routingMode === 'api-only' || parsed.routingMode === 'subscription-first') &&
        typeof parsed.paidCreditUsd === 'number' &&
        typeof parsed.subscriptionUsedUnits === 'number' &&
        typeof parsed.subscriptionCapUnits === 'number'
      ) {
        rows.push(parsed as FuelSpendLedgerRow);
      }
    } catch {
      // Skip partial trailing line
    }
  }
  return rows;
}

/**
 * Compute a verified before/after cost-optimization proof over matched workloads in `windowDays`.
 * Fail-closed (`insufficient-evidence`) when no matched workloads exist in the window.
 */
export function buildCostOptimizerProof(input: CostOptimizerProofInput): CostOptimizerProofReport {
  const nowMs = (input.now ?? new Date()).getTime();
  const cutoffMs = nowMs - input.windowDays * MS_PER_DAY;

  const inWindow = input.rows.filter((row) => {
    const tsMs = Date.parse(row.ts);
    return Number.isFinite(tsMs) && tsMs >= cutoffMs && tsMs <= nowMs;
  });

  const beforeByWorkload = new Map<string, FuelSpendLedgerRow[]>();
  const afterByWorkload = new Map<string, FuelSpendLedgerRow[]>();

  for (const row of inWindow) {
    const bucket = row.routingMode === 'api-only' ? beforeByWorkload : afterByWorkload;
    const list = bucket.get(row.workloadKey) ?? [];
    list.push(row);
    bucket.set(row.workloadKey, list);
  }

  const matchedKeys = [...beforeByWorkload.keys()]
    .filter((k) => afterByWorkload.has(k))
    .sort();

  const digest = (payload: unknown): string =>
    createHash('sha256').update(JSON.stringify(payload)).digest('hex');

  if (matchedKeys.length === 0) {
    const receiptSha256 = digest({
      status: 'insufficient-evidence',
      windowDays: input.windowDays,
      sourceCommand: input.sourceCommand,
    });
    return {
      status: 'insufficient-evidence',
      publicationStatus: 'draft-awaiting-approval',
      pricingDisclosed: false,
      windowDays: input.windowDays,
      matchedWorkloads: 0,
      beforePaidCreditUsd: 0,
      afterPaidCreditUsd: 0,
      savedUsd: 0,
      savedPct: 0,
      beforeSubscriptionUtilizationPct: 0,
      afterSubscriptionUtilizationPct: 0,
      sourceCommand: input.sourceCommand,
      receiptSha256,
      markdownTable: '| Metric | Before | After | Delta |\n|---|---:|---:|---:|\n| Matched workloads | 0 | 0 | insufficient evidence |',
      homepageDraftEn: 'Measurement pending: collect matched before/after ledger rows before publishing cost-savings figures.',
    };
  }

  let beforePaid = 0;
  let afterPaid = 0;
  let beforeSubUsed = 0;
  let beforeSubCap = 0;
  let afterSubUsed = 0;
  let afterSubCap = 0;

  for (const key of matchedKeys) {
    const bList = beforeByWorkload.get(key)!;
    const aList = afterByWorkload.get(key)!;
    const pairCount = Math.min(bList.length, aList.length);
    for (let i = 0; i < pairCount; i++) {
      const b = bList[i]!;
      const a = aList[i]!;
      beforePaid += b.paidCreditUsd;
      afterPaid += a.paidCreditUsd;
      beforeSubUsed += b.subscriptionUsedUnits;
      beforeSubCap += b.subscriptionCapUnits;
      afterSubUsed += a.subscriptionUsedUnits;
      afterSubCap += a.subscriptionCapUnits;
    }
  }

  const beforePaidCreditUsd = round2(beforePaid);
  const afterPaidCreditUsd = round2(afterPaid);
  const savedUsd = round2(beforePaidCreditUsd - afterPaidCreditUsd);
  const savedPct = beforePaidCreditUsd > 0 ? round1((savedUsd / beforePaidCreditUsd) * 100) : 0;
  const beforeSubscriptionUtilizationPct = beforeSubCap > 0 ? round1((beforeSubUsed / beforeSubCap) * 100) : 0;
  const afterSubscriptionUtilizationPct = afterSubCap > 0 ? round1((afterSubUsed / afterSubCap) * 100) : 0;

  const receiptSha256 = digest({
    windowDays: input.windowDays,
    matchedWorkloads: matchedKeys.length,
    beforePaidCreditUsd,
    afterPaidCreditUsd,
    savedUsd,
    savedPct,
    beforeSubscriptionUtilizationPct,
    afterSubscriptionUtilizationPct,
    sourceCommand: input.sourceCommand,
  });

  const markdownTable = [
    '| Metric | Before (API-only) | After (Subscription-first) | Delta |',
    '|---|---:|---:|---:|',
    `| Matched workloads (${input.windowDays}d) | ${matchedKeys.length} | ${matchedKeys.length} | parity |`,
    `| Paid API credit spend (USD) | $${beforePaidCreditUsd.toFixed(2)} | $${afterPaidCreditUsd.toFixed(2)} | -$${savedUsd.toFixed(2)} (${savedPct.toFixed(1)}%) |`,
    `| Subscription window utilization | ${beforeSubscriptionUtilizationPct.toFixed(1)}% | ${afterSubscriptionUtilizationPct.toFixed(1)}% | +${round1(afterSubscriptionUtilizationPct - beforeSubscriptionUtilizationPct).toFixed(1)}pp |`,
  ].join('\n');

  const homepageDraftEn = [
    `Drop in your existing AI keys and let Elanous route work through your available subscription headroom before touching paid API credits.`,
    `Across ${matchedKeys.length} matched workloads over a ${input.windowDays}-day ledger measurement, subscription-first routing increased subscription window utilization from ${beforeSubscriptionUtilizationPct.toFixed(1)}% to ${afterSubscriptionUtilizationPct.toFixed(1)}% and cut paid API credit usage by ${savedPct.toFixed(1)}% ($${beforePaidCreditUsd.toFixed(2)} -> $${afterPaidCreditUsd.toFixed(2)}).`,
    `Source command: \`${input.sourceCommand}\` (receipt ${receiptSha256.slice(0, 12)} · draft awaiting explicit publication approval).`,
  ].join(' ');

  return {
    status: 'proven',
    publicationStatus: 'draft-awaiting-approval',
    pricingDisclosed: false,
    windowDays: input.windowDays,
    matchedWorkloads: matchedKeys.length,
    beforePaidCreditUsd,
    afterPaidCreditUsd,
    savedUsd,
    savedPct,
    beforeSubscriptionUtilizationPct,
    afterSubscriptionUtilizationPct,
    sourceCommand: input.sourceCommand,
    receiptSha256,
    markdownTable,
    homepageDraftEn,
  };
}
