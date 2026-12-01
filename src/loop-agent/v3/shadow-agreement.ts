// Shared loop-agent v3 shadow-vs-live decision agreement evaluator.
// Generic across any coordinator loop agent transitioning shadow -> live (zero agent-specific logic).
// Supports explicit out-of-scope owner attribution (e.g. excluding DSP assignment decisions from
// TC's tech/landing/repair agreement numerator and denominator per OP #247606).

export interface ShadowDecisionRecord {
  readonly id: string;
  readonly category: string;
  readonly actualDecision: string;
  readonly shadowDecision: string;
  readonly attributedOwner?: string;
}

export interface ShadowAgreementOptions {
  /** Categories included in the agent's shadow agreement numerator & denominator. */
  readonly inScopeCategories: readonly string[];
  /** Optional owner label for out-of-scope categories (e.g. { assign: 'DSP' }). */
  readonly outOfScopeOwnerByCategory?: Readonly<Record<string, string>>;
  /** Minimum in-scope sample count required for go-live eligibility (e.g. 30). */
  readonly minSamples: number;
  /** Minimum agreement ratio in (0, 1] required for go-live eligibility (e.g. 0.90). */
  readonly goLiveThreshold: number;
}

export interface CategoryAgreement {
  readonly total: number;
  readonly matched: number;
  readonly rate: number;
}

export interface ShadowDivergence {
  readonly id: string;
  readonly category: string;
  readonly actualDecision: string;
  readonly shadowDecision: string;
}

export interface ShadowAgreementReport {
  readonly totalRecords: number;
  readonly inScopeTotal: number;
  readonly matched: number;
  readonly diverged: number;
  readonly agreementRate: number;
  readonly agreementPct: number;
  readonly minSamples: number;
  readonly goLiveThreshold: number;
  readonly goLiveEligible: boolean;
  readonly byCategory: Readonly<Record<string, CategoryAgreement>>;
  readonly excludedByOwner: Readonly<Record<string, number>>;
  readonly divergences: readonly ShadowDivergence[];
  readonly summaryLine: string;
}

/** Evaluate shadow decisions against historical coordinator decisions with fail-closed go-live gating. */
export function evaluateShadowAgreement(
  records: readonly ShadowDecisionRecord[],
  opts: ShadowAgreementOptions,
): ShadowAgreementReport {
  if (!Number.isInteger(opts.minSamples) || opts.minSamples < 1) {
    throw new Error('shadow-agreement: minSamples must be integer >= 1');
  }
  if (!Number.isFinite(opts.goLiveThreshold) || opts.goLiveThreshold <= 0 || opts.goLiveThreshold > 1) {
    throw new Error('shadow-agreement: goLiveThreshold must be in (0, 1]');
  }

  const inScopeSet = new Set(opts.inScopeCategories);
  const byCategory: Record<string, { total: number; matched: number; rate: number }> = {};
  for (const cat of opts.inScopeCategories) {
    byCategory[cat] = { total: 0, matched: 0, rate: 0 };
  }
  const excludedByOwner: Record<string, number> = {};
  const divergences: ShadowDivergence[] = [];

  let inScopeTotal = 0;
  let matched = 0;

  for (const rec of records) {
    if (!inScopeSet.has(rec.category)) {
      const owner = rec.attributedOwner ?? opts.outOfScopeOwnerByCategory?.[rec.category] ?? 'OTHER';
      excludedByOwner[owner] = (excludedByOwner[owner] ?? 0) + 1;
      continue;
    }
    inScopeTotal += 1;
    const bucket = byCategory[rec.category]!;
    bucket.total += 1;
    if (rec.actualDecision === rec.shadowDecision) {
      matched += 1;
      bucket.matched += 1;
    } else {
      divergences.push({
        id: rec.id,
        category: rec.category,
        actualDecision: rec.actualDecision,
        shadowDecision: rec.shadowDecision,
      });
    }
  }

  for (const bucket of Object.values(byCategory)) {
    bucket.rate = bucket.total === 0 ? 0 : bucket.matched / bucket.total;
  }

  const agreementRate = inScopeTotal === 0 ? 0 : matched / inScopeTotal;
  const agreementPct = Math.round(agreementRate * 1000) / 10;
  const goLiveEligible = inScopeTotal >= opts.minSamples && agreementRate >= opts.goLiveThreshold;
  const excludedText = Object.entries(excludedByOwner)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([owner, count]) => `${owner}=${count}`)
    .join(',');

  const summaryLine =
    `shadow agreement ${matched}/${inScopeTotal} (${agreementPct.toFixed(1)}%)`
    + ` · threshold ${Math.round(opts.goLiveThreshold * 100)}% (min ${opts.minSamples})`
    + (excludedText ? ` · excluded: ${excludedText}` : '')
    + ` · goLiveEligible=${goLiveEligible}`;

  return {
    totalRecords: records.length,
    inScopeTotal,
    matched,
    diverged: inScopeTotal - matched,
    agreementRate,
    agreementPct,
    minSamples: opts.minSamples,
    goLiveThreshold: opts.goLiveThreshold,
    goLiveEligible,
    byCategory,
    excludedByOwner,
    divergences,
    summaryLine,
  };
}
