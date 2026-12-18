import type { LedgerRow, RefusalClass } from './land-graph.js';
import {
  isHealablePregateMergeMain,
  isLauncherInfraFailure,
  legacyGuardError,
  legacyIsolationUnmeasured,
  legacyRc3Misclassification,
  legacyWaiverMisclassification,
} from './red-receipt.js';

export interface LandRefusalDeath {
  readonly id: string;
  readonly kind: 'land-refused';
  readonly ref: string;
  readonly at: string;
  readonly cls: string | null;
  readonly text: string;
}

const HEALABLE_LAND_CONFLICTS = new Set<string>(['merge-conflict', 'stale-base-revert']);

const REPAIR_HEALED_RESULTS = new Set<string>(['repaired', 'up-to-date']);

function extractLandRefusalDeathsCore(
  rows: readonly LedgerRow[],
  sinceMs: number,
  classifyFallback: (rc: number, why: string) => RefusalClass | null,
  repairRows: readonly RepairOutcomeSummary[],
): { deaths: LandRefusalDeath[]; lastRefusal: Map<number, string> } {
  const landedAtByPr = new Map<number, number>();
  const healedHeads = new Set<string>();
  const healedAtByHead = new Map<string, number>();
  const recordHealedAt = (key: string, at: string | undefined): void => {
    // Legacy callers may omit time; preserve their existing head-only semantics.
    const time = at === undefined ? Infinity : Date.parse(at);
    if (!Number.isNaN(time) && time > (healedAtByHead.get(key) ?? -Infinity)) healedAtByHead.set(key, time);
  };
  const autoMergedKeys = new Set<string>();
  for (const r of rows) {
    if (r.synthetic || r.mode !== 'live') continue;
    if (r.event === 'landed') {
      const t = Date.parse(r.doneAt ?? r.at);
      if (Number.isFinite(t) && t > (landedAtByPr.get(r.pr) ?? -Infinity)) landedAtByPr.set(r.pr, t);
    } else if (r.event === 'smart-merge' && r.result === 'auto-merged') {
      healedHeads.add(`${r.pr}:${r.head}`);
      recordHealedAt(`${r.pr}:${r.head}`, r.at);
    } else if (r.event === 'refused' && r.autoMerge && r.cls) {
      autoMergedKeys.add(`${r.pr}:${r.head}:${r.cls}`);
    }
  }
  for (const rr of repairRows) {
    if (!rr.synthetic && REPAIR_HEALED_RESULTS.has(rr.result)) {
      healedHeads.add(`${rr.pr}:${rr.head}`);
      recordHealedAt(`${rr.pr}:${rr.head}`, rr.at);
    }
  }
  const deaths: LandRefusalDeath[] = [];
  const lastRefusal = new Map<number, string>();
  const seen = new Set<string>();
  for (const r of rows) {
    const isRefusal = r.event === 'refused' || (r.event === 'decision' && r.action === 'refuse');
    if (!isRefusal || r.synthetic || r.mode !== 'live') continue;
    const cls = r.cls ?? classifyFallback(1, r.why ?? '') ?? null;
    if (cls === 'waits-on-base' || cls === 'base-not-main') continue;
    if (
      legacyGuardError(cls ?? undefined, r.why)
      || legacyWaiverMisclassification(cls ?? undefined, r.why)
      || legacyRc3Misclassification(cls ?? undefined, r.why)
      || legacyIsolationUnmeasured(cls ?? undefined, r.why)
    ) continue;
    if (cls === 'pregate-red' && isLauncherInfraFailure(r.why)) continue;
    if (r.autoMerge) continue;
    if (r.event === 'decision' && cls && (r.why ?? '').startsWith('gate refused this head: ') && autoMergedKeys.has(`${r.pr}:${r.head}:${cls}`)) continue;
    const atMs = Date.parse(r.at);
    const healedPregate = cls === 'pregate-red' && isHealablePregateMergeMain(r.why)
      && Number.isFinite(atMs) && ((landedAtByPr.get(r.pr) ?? -Infinity) >= atMs || (healedAtByHead.get(`${r.pr}:${r.head}`) ?? -Infinity) >= atMs);
    // Report retryable GitHub failures below, but they cannot explain why a PR closed.
    if (cls && cls !== 'gh-error' && !healedPregate) lastRefusal.set(r.pr, cls);
    if (!Number.isFinite(atMs) || atMs < sinceMs) continue;
    const healableConflict = !!cls && (HEALABLE_LAND_CONFLICTS.has(cls) || (cls === 'pregate-red' && isHealablePregateMergeMain(r.why)));
    if (cls === 'pregate-red' ? healedPregate : healableConflict && ((landedAtByPr.get(r.pr) ?? -Infinity) >= atMs || healedHeads.has(`${r.pr}:${r.head}`))) continue;
    const id = `land:${r.pr}:${String(r.head).slice(0, 12)}:${cls ?? '?'}`;
    if (seen.has(id)) continue;
    seen.add(id);
    deaths.push({ id, kind: 'land-refused', ref: `pr:${r.pr}`, at: r.at, cls, text: String(r.why ?? '').slice(0, 300) });
  }
  return { deaths, lastRefusal };
}

export interface RepairOutcomeSummary {
  readonly pr: number;
  readonly head: string;
  readonly result: string;
  readonly at?: string;
  readonly synthetic?: boolean;
}

/**
 * Pure extraction of land-refusal deaths from land-graph ledger rows:
 * - ignores legacy unconfirmed guard errors (`legacyGuardError`), waiver rc=3 rows (`legacyWaiverMisclassification`),
 *   and legacy land rc=3 fetch errors (`legacyRc3Misclassification`);
 * - ignores `autoMerge: true` handoffs (including `gate refused this head:` sticky re-broadcasts of them)
 *   per LAND-SMART-MERGE-NOT-REFUSE ①;
 * - ignores transient merge-conflict / stale-base-revert refusals healed by smart-merge or later land.
 */
export function extractLandRefusalDeaths(
  rows: readonly LedgerRow[],
  sinceMs: number,
  classifyFallback: (rc: number, why: string) => RefusalClass | null,
): { deaths: LandRefusalDeath[]; lastRefusal: Map<number, string> } {
  return extractLandRefusalDeathsCore(rows, sinceMs, classifyFallback, []);
}

/** Variant of `extractLandRefusalDeaths` that also excludes heads healed by `repair-lane` (`repaired` / `up-to-date`). */
export function extractLandRefusalDeathsWithRepairs(
  rows: readonly LedgerRow[],
  sinceMs: number,
  classifyFallback: (rc: number, why: string) => RefusalClass | null,
  repairRows: readonly RepairOutcomeSummary[],
): { deaths: LandRefusalDeath[]; lastRefusal: Map<number, string> } {
  return extractLandRefusalDeathsCore(rows, sinceMs, classifyFallback, repairRows);
}
