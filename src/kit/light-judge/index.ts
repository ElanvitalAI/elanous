import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';

export interface LightJudgePolicy {
  readonly schema: number;
  readonly policyId: string;
  readonly badge: {
    readonly verifiedId: 'verified';
    readonly verifiedLabel: string;
    readonly unverifiedId: 'unverified';
    readonly unverifiedLabel: string;
  };
  readonly criteria: {
    readonly requireSameHead: boolean;
    readonly requireReceiptSha256: boolean;
    readonly allowedReceiptStatuses: readonly string[];
    readonly minSimScenariosPassed: number;
    readonly maxSimRegressions: number;
    readonly maxSimMalformed: number;
    readonly requiredSimEngines: readonly string[];
    readonly requireZeroSecurityBlockers: boolean;
  };
  readonly autoMerge: {
    readonly enabled: boolean;
    readonly requireVerifiedBadge: boolean;
    readonly forbidMergeOnHeadDrift: boolean;
    readonly blockedPathsRequireHuman: readonly string[];
  };
}

export interface LightJudgeTestReceipt {
  readonly headSha: string;
  readonly status: string;
  readonly receiptSha256: string;
  readonly securityBlockers?: readonly string[];
}

export interface LightJudgeSimEvidence {
  readonly headSha: string;
  readonly passedScenarios: number;
  readonly regressions: number;
  readonly malformed: number;
  readonly engines: readonly string[];
}

export interface LightJudgeInput {
  readonly projectId: string;
  readonly prNumber: number;
  readonly currentHeadSha: string;
  readonly changedPaths: readonly string[];
  readonly receipt: LightJudgeTestReceipt | null;
  readonly sim: LightJudgeSimEvidence | null;
}

export interface LightJudgeVerdict {
  readonly projectId: string;
  readonly prNumber: number;
  readonly headSha: string;
  readonly judgeSeatRequired: false;
  readonly badge: 'verified' | 'unverified';
  readonly badgeLabel: string;
  readonly autoMergeEligible: boolean;
  readonly requiresHumanReview: boolean;
  readonly reasons: readonly string[];
  readonly canonicalHash: string;
}

export interface AutoMergeDecision {
  readonly verdict: LightJudgeVerdict;
  readonly merged: boolean;
  readonly mergeReceiptId?: string;
}

const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`light-judge policy field ${field} must be a non-empty string`);
  }
  return value.trim();
}

function asFiniteNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`light-judge policy field ${field} must be a finite number`);
  }
  return value;
}

function asStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new Error(`light-judge policy field ${field} must be a string array`);
  }
  return value.map((item) => (item as string).trim());
}

/** Load and validate the declarative light-judge-per-project YAML policy. */
export function loadLightJudgePolicy(yamlPath: string): LightJudgePolicy {
  const parsed = parseYaml(readFileSync(yamlPath, 'utf8'));
  if (!isRecord(parsed)) throw new Error('light-judge policy YAML must be a mapping');

  const badgeRaw = parsed.badge;
  const criteriaRaw = parsed.criteria;
  const autoMergeRaw = parsed.auto_merge;
  if (!isRecord(badgeRaw) || !isRecord(criteriaRaw) || !isRecord(autoMergeRaw)) {
    throw new Error('light-judge policy requires badge, criteria, and auto_merge mappings');
  }

  return {
    schema: asFiniteNumber(parsed.schema, 'schema'),
    policyId: asNonEmptyString(parsed.policy_id, 'policy_id'),
    badge: {
      verifiedId: 'verified',
      verifiedLabel: asNonEmptyString(badgeRaw.verified_label, 'badge.verified_label'),
      unverifiedId: 'unverified',
      unverifiedLabel: asNonEmptyString(badgeRaw.unverified_label, 'badge.unverified_label'),
    },
    criteria: {
      requireSameHead: criteriaRaw.require_same_head === true,
      requireReceiptSha256: criteriaRaw.require_receipt_sha256 === true,
      allowedReceiptStatuses: asStringArray(criteriaRaw.allowed_receipt_statuses, 'criteria.allowed_receipt_statuses'),
      minSimScenariosPassed: asFiniteNumber(criteriaRaw.min_sim_scenarios_passed, 'criteria.min_sim_scenarios_passed'),
      maxSimRegressions: asFiniteNumber(criteriaRaw.max_sim_regressions, 'criteria.max_sim_regressions'),
      maxSimMalformed: asFiniteNumber(criteriaRaw.max_sim_malformed, 'criteria.max_sim_malformed'),
      requiredSimEngines: asStringArray(criteriaRaw.required_sim_engines, 'criteria.required_sim_engines'),
      requireZeroSecurityBlockers: criteriaRaw.require_zero_security_blockers === true,
    },
    autoMerge: {
      enabled: autoMergeRaw.enabled === true,
      requireVerifiedBadge: autoMergeRaw.require_verified_badge === true,
      forbidMergeOnHeadDrift: autoMergeRaw.forbid_merge_on_head_drift === true,
      blockedPathsRequireHuman: asStringArray(autoMergeRaw.blocked_paths_require_human, 'auto_merge.blocked_paths_require_human'),
    },
  };
}

/** Evaluate whether same-head test receipt + sim-world evidence qualify for the seat-free verified badge and auto-merge. */
export function evaluateLightJudgeBadge(
  policy: LightJudgePolicy,
  input: LightJudgeInput,
): LightJudgeVerdict {
  const reasons: string[] = [];

  if (!input.receipt) {
    reasons.push('receipt_missing');
  } else {
    if (policy.criteria.requireSameHead && input.receipt.headSha !== input.currentHeadSha) {
      reasons.push(`receipt_head_mismatch:${input.receipt.headSha}!=${input.currentHeadSha}`);
    }
    if (!policy.criteria.allowedReceiptStatuses.includes(input.receipt.status)) {
      reasons.push(`receipt_status_not_green:${input.receipt.status}`);
    }
    if (policy.criteria.requireReceiptSha256 && !SHA256_HEX_RE.test(input.receipt.receiptSha256)) {
      reasons.push('receipt_sha256_invalid');
    }
    if (policy.criteria.requireZeroSecurityBlockers && (input.receipt.securityBlockers?.length ?? 0) > 0) {
      reasons.push(`security_blockers:${input.receipt.securityBlockers!.join(',')}`);
    }
  }

  if (!input.sim) {
    reasons.push('sim_evidence_missing');
  } else {
    if (policy.criteria.requireSameHead && input.sim.headSha !== input.currentHeadSha) {
      reasons.push(`sim_head_mismatch:${input.sim.headSha}!=${input.currentHeadSha}`);
    }
    if (input.sim.passedScenarios < policy.criteria.minSimScenariosPassed) {
      reasons.push(`sim_passed_below_min:${input.sim.passedScenarios}`);
    }
    if (input.sim.regressions > policy.criteria.maxSimRegressions) {
      reasons.push(`sim_regressions:${input.sim.regressions}`);
    }
    if (input.sim.malformed > policy.criteria.maxSimMalformed) {
      reasons.push(`sim_malformed:${input.sim.malformed}`);
    }
    for (const reqEngine of policy.criteria.requiredSimEngines) {
      if (!input.sim.engines.includes(reqEngine)) {
        reasons.push(`sim_missing_engine:${reqEngine}`);
      }
    }
  }

  const badge: 'verified' | 'unverified' = reasons.length === 0 ? policy.badge.verifiedId : policy.badge.unverifiedId;
  const badgeLabel = badge === 'verified' ? policy.badge.verifiedLabel : policy.badge.unverifiedLabel;

  const sensitiveHits = input.changedPaths.filter((p) =>
    policy.autoMerge.blockedPathsRequireHuman.some((prefix) => p.startsWith(prefix)),
  );
  const requiresHumanReview = sensitiveHits.length > 0;
  if (requiresHumanReview) {
    reasons.push(`human_review_required_paths:${sensitiveHits.sort().join(',')}`);
  }

  const headAligned = input.receipt?.headSha === input.currentHeadSha && input.sim?.headSha === input.currentHeadSha;
  const autoMergeEligible = policy.autoMerge.enabled
    && (!policy.autoMerge.requireVerifiedBadge || badge === 'verified')
    && (!policy.autoMerge.forbidMergeOnHeadDrift || headAligned)
    && !requiresHumanReview;

  const payload = {
    projectId: input.projectId,
    prNumber: input.prNumber,
    headSha: input.currentHeadSha,
    judgeSeatRequired: false as const,
    badge,
    badgeLabel,
    autoMergeEligible,
    requiresHumanReview,
    reasons,
  };
  const canonicalHash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');

  return {
    ...payload,
    canonicalHash,
  };
}

/** Execute seat-free per-project auto-merge strictly when light-judge criteria pass and no human-gated path is touched. */
export async function executeLightJudgeAutoMerge(
  policy: LightJudgePolicy,
  input: LightJudgeInput,
  mergePort: { readonly merge: (prNumber: number, headSha: string) => Promise<{ readonly receiptId: string }> },
): Promise<AutoMergeDecision> {
  const verdict = evaluateLightJudgeBadge(policy, input);
  if (!verdict.autoMergeEligible) {
    return { verdict, merged: false };
  }
  const merged = await mergePort.merge(input.prNumber, input.currentHeadSha);
  return {
    verdict,
    merged: true,
    mergeReceiptId: merged.receiptId,
  };
}
