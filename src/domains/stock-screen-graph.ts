// MKT-STOCK-SCREEN-GRAPH (0.4.13 P2) — Maps 4 screening predicates across a stock universe,
// persists candidates to `ledger:screen-result@1` with sourceId provenance, and restricts
// deep-dive panel execution strictly to screened candidates.

import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export const SCREEN_RESULT_LEDGER_CONTRACT = 'ledger:screen-result@1' as const;
export const STOCK_SCREEN_PREDICATES = [
  'valuation_cap',
  'momentum_floor',
  'foreign_flow_floor',
  'liquidity_floor',
] as const;
export type StockScreenPredicateId = (typeof STOCK_SCREEN_PREDICATES)[number];

export interface StockScreenPolicy {
  readonly version: 1;
  readonly ledgerContract: typeof SCREEN_RESULT_LEDGER_CONTRACT;
  readonly maxForwardPe: number;
  readonly minRelStrength60d: number;
  readonly minForeignNetBuy20d: number;
  readonly minAvgDailyVolumeUsd: number;
  readonly panelDeepDiveOnlyCandidates: boolean;
  readonly maxCandidates: number;
}

export interface StockScreenUniverseRow {
  readonly symbol: string;
  readonly sourceId: string;
  readonly forwardPe: number;
  readonly relStrength60d: number;
  readonly foreignNetBuy20d: number;
  readonly avgDailyVolumeUsd: number;
}

export interface ScreenedStockCandidate {
  readonly symbol: string;
  readonly sourceId: string;
  readonly passedPredicates: readonly StockScreenPredicateId[];
  readonly scoreRankKey: number;
}

export interface RejectedStockRow {
  readonly symbol: string;
  readonly sourceId: string;
  readonly failedPredicates: readonly string[];
}

export interface ScreenResultLedgerRow {
  readonly contract: typeof SCREEN_RESULT_LEDGER_CONTRACT;
  readonly runId: string;
  readonly asOf: string;
  readonly universeCount: number;
  readonly candidates: readonly ScreenedStockCandidate[];
  readonly rejected: readonly RejectedStockRow[];
  readonly sourceIds: readonly string[];
  readonly canonicalHash: string;
}

export interface PanelDeepDiveReview {
  readonly symbol: string;
  readonly sourceId: string;
  readonly summary: string;
}

export interface StockScreenGraphRunResult {
  readonly ledgerRow: ScreenResultLedgerRow;
  readonly panelInvokedSymbols: readonly string[];
  readonly panelReviews: readonly PanelDeepDiveReview[];
  readonly canonicalHash: string;
}

export const DEFAULT_STOCK_SCREEN_POLICY_PATH = join(
  resolve(import.meta.dir, '../..'),
  'graphs/policies/mkt-stock-screen-graph.yaml',
);

function reqFinite(v: unknown, label: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new Error(`mkt-stock-screen-graph policy: ${label} must be a finite number`);
  }
  return v;
}

/** Parse and validate graphs/policies/mkt-stock-screen-graph.yaml (fail-closed). */
export function parseStockScreenPolicy(yamlText: string): StockScreenPolicy {
  const raw = parseYaml(yamlText) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object' || raw.version !== 1) {
    throw new Error('mkt-stock-screen-graph policy: version must be 1');
  }
  const p = (raw.predicates ?? {}) as Record<string, unknown>;
  return {
    version: 1,
    ledgerContract: SCREEN_RESULT_LEDGER_CONTRACT,
    maxForwardPe: reqFinite(p.max_forward_pe, 'predicates.max_forward_pe'),
    minRelStrength60d: reqFinite(p.min_rel_strength_60d, 'predicates.min_rel_strength_60d'),
    minForeignNetBuy20d: reqFinite(p.min_foreign_net_buy_20d, 'predicates.min_foreign_net_buy_20d'),
    minAvgDailyVolumeUsd: reqFinite(p.min_avg_daily_volume_usd, 'predicates.min_avg_daily_volume_usd'),
    panelDeepDiveOnlyCandidates: raw.panel_deep_dive_only_candidates !== false,
    maxCandidates: reqFinite(raw.max_candidates, 'max_candidates'),
  };
}

export function loadStockScreenPolicy(path = DEFAULT_STOCK_SCREEN_POLICY_PATH): StockScreenPolicy {
  if (!existsSync(path)) throw new Error(`mkt-stock-screen-graph policy missing: ${path}`);
  return parseStockScreenPolicy(readFileSync(path, 'utf8'));
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

/** Map all 4 screening predicates across the stock universe, write ledger:screen-result@1, and run panel deep-dive on candidates only. */
export async function runStockScreenGraph(
  input: {
    readonly runId: string;
    readonly asOf: string;
    readonly universe: readonly StockScreenUniverseRow[];
  },
  policy: StockScreenPolicy,
  options: {
    readonly ledgerPath?: string;
    readonly runPanelDeepDive?: (candidate: ScreenedStockCandidate) => Promise<PanelDeepDiveReview>;
  } = {},
): Promise<StockScreenGraphRunResult> {
  const ordered = [...input.universe].sort((a, b) => a.symbol.localeCompare(b.symbol));
  const candidates: ScreenedStockCandidate[] = [];
  const rejected: RejectedStockRow[] = [];

  for (const row of ordered) {
    const symbol = row.symbol.trim().toUpperCase();
    const sourceId = row.sourceId.trim();
    const failed: string[] = [];

    if (!sourceId) failed.push('missing-source-id');
    if (!(row.forwardPe > 0 && row.forwardPe <= policy.maxForwardPe)) failed.push('valuation_cap');
    if (!(row.relStrength60d >= policy.minRelStrength60d)) failed.push('momentum_floor');
    if (!(row.foreignNetBuy20d >= policy.minForeignNetBuy20d)) failed.push('foreign_flow_floor');
    if (!(row.avgDailyVolumeUsd >= policy.minAvgDailyVolumeUsd)) failed.push('liquidity_floor');

    if (failed.length === 0) {
      const scoreRankKey = round4(
        (policy.maxForwardPe - row.forwardPe) + row.relStrength60d * 100 + Math.min(row.foreignNetBuy20d / 1_000_000, 100),
      );
      candidates.push({
        symbol,
        sourceId,
        passedPredicates: [...STOCK_SCREEN_PREDICATES],
        scoreRankKey,
      });
    } else {
      rejected.push({ symbol, sourceId, failedPredicates: failed });
    }
  }

  candidates.sort((a, b) => b.scoreRankKey - a.scoreRankKey || a.symbol.localeCompare(b.symbol));
  const cappedCandidates = candidates.slice(0, policy.maxCandidates);
  const sourceIds = [...new Set(cappedCandidates.map((c) => c.sourceId))].sort();

  const ledgerCore = {
    contract: SCREEN_RESULT_LEDGER_CONTRACT,
    runId: input.runId,
    asOf: input.asOf,
    universeCount: ordered.length,
    candidates: cappedCandidates,
    rejected,
    sourceIds,
  };
  const canonicalHash = createHash('sha256').update(JSON.stringify(ledgerCore)).digest('hex');
  const ledgerRow: ScreenResultLedgerRow = { ...ledgerCore, canonicalHash };

  if (options.ledgerPath) {
    mkdirSync(dirname(options.ledgerPath), { recursive: true });
    appendFileSync(options.ledgerPath, `${JSON.stringify(ledgerRow)}\n`, 'utf8');
  }

  // Panel deep-dive runs strictly on screened candidates (0 invocations on rejected rows).
  const panelReviews: PanelDeepDiveReview[] = [];
  const panelInvokedSymbols: string[] = [];
  if (options.runPanelDeepDive) {
    for (const candidate of cappedCandidates) {
      panelInvokedSymbols.push(candidate.symbol);
      panelReviews.push(await options.runPanelDeepDive(candidate));
    }
  }

  return {
    ledgerRow,
    panelInvokedSymbols,
    panelReviews,
    canonicalHash,
  };
}
