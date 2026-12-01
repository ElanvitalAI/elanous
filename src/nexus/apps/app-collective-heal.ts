// APP-COLLECTIVE-HEAL (0.4.19 · 내부 문서 `app-dev-observe-heal` §5):
// Opt-in collective healing pattern export & k-anonymous aggregation:
// - Strict opt-in (default OFF: zero data leaves user's Nexus when disabled).
// - Closed allowlist schema with typed fields only; unknown fields dropped with field-name warnings (zero raw text, zero values, zero PII).
// - Shared secret/canary exposure scan before export (reuses redactSecretText + canary check).
// - Anonymous statistics gated on minimum distinct app sample count (below threshold -> "통계 없음", zero raw-pattern read API).
// - Converts qualifying anonymous statistics into KnowhowFragment compatible with `src/knowhow/pack.ts`.

import { createHash } from 'node:crypto';
import { redactSecretText } from '../../debug/secret-redaction.js';
import type { KnowhowFragment } from '../../knowhow/pack.js';

export type AppDevStage = 'build' | 'simulate' | 'deploy' | 'runtime' | 'credential';
export type FixChangeKind = 'add' | 'remove' | 'replace_value';
export type FixCategoryCode =
  | 'CONTRACT_FIELD_FIX'
  | 'CONNECTOR_CONFIG_FIX'
  | 'ROUTE_BINDING_FIX'
  | 'CREDENTIAL_SCOPE_FIX'
  | 'RUNTIME_GUARD_FIX';

export interface CollectiveFixShape {
  readonly contractPath: string;
  readonly changeKind: FixChangeKind;
  readonly categoryCode: FixCategoryCode;
}

export interface CollectiveHealPattern {
  readonly templateId: string;
  readonly templateVersion: string;
  readonly stage: AppDevStage;
  readonly errorCode: string;
  readonly connector: string | null;
  readonly fixShape: CollectiveFixShape;
  readonly receiptPassed: boolean;
}

export interface CollectiveExportResult {
  readonly exported: boolean;
  readonly reason?:
    | 'opt-in-disabled'
    | 'invalid-allowlist-field'
    | 'secret-exposure-blocked';
  readonly pattern?: CollectiveHealPattern;
  readonly droppedUnknownFields: readonly string[];
  readonly warnings: readonly string[];
}

export interface CollectiveHealSubmission {
  readonly anonymousAppCohortHash: string;
  readonly pattern: CollectiveHealPattern;
  readonly submittedAtMs: number;
}

export interface AnonymousHealStat {
  readonly templateId: string;
  readonly templateVersion: string;
  readonly stage: AppDevStage;
  readonly errorCode: string;
  readonly connector: string | null;
  readonly fixShape: CollectiveFixShape;
  readonly distinctApps: number;
  readonly passedCount: number;
  readonly passRate: number;
}

export interface CollectiveStatsQueryResult {
  readonly status: 'ok' | 'no_stats';
  readonly label: '통계 있음' | '통계 없음';
  readonly stats: readonly AnonymousHealStat[];
}

export interface CollectiveAggregatorConfig {
  readonly minSampleCount: number;
  readonly retentionMs: number;
}

const VALID_STAGES = new Set<AppDevStage>(['build', 'simulate', 'deploy', 'runtime', 'credential']);
const VALID_CHANGE_KINDS = new Set<FixChangeKind>(['add', 'remove', 'replace_value']);
const VALID_CATEGORY_CODES = new Set<FixCategoryCode>([
  'CONTRACT_FIELD_FIX',
  'CONNECTOR_CONFIG_FIX',
  'ROUTE_BINDING_FIX',
  'CREDENTIAL_SCOPE_FIX',
  'RUNTIME_GUARD_FIX',
]);

const ALLOWED_TOP_LEVEL_KEYS = new Set<string>([
  'templateId',
  'templateVersion',
  'stage',
  'errorCode',
  'connector',
  'fixShape',
  'receiptPassed',
]);

const ALLOWED_FIX_SHAPE_KEYS = new Set<string>(['contractPath', 'changeKind', 'categoryCode']);

const SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/;
const ERROR_CODE_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const CONTRACT_PATH_RE = /^[a-zA-Z_][a-zA-Z0-9_-]*(?:\.[a-zA-Z_][a-zA-Z0-9_-]*)*$/;
const CANARY_TOKEN_RE = /\bELN-CANARY-[A-Z0-9_-]{6,}\b/;

function containsSecretOrCanary(text: string): boolean {
  return CANARY_TOKEN_RE.test(text) || redactSecretText(text) !== text;
}

export function exportCollectiveHealPattern(opts: {
  readonly optIn: boolean;
  readonly rawInput: Readonly<Record<string, unknown>>;
}): CollectiveExportResult {
  if (!opts.optIn) {
    return {
      exported: false,
      reason: 'opt-in-disabled',
      droppedUnknownFields: [],
      warnings: [],
    };
  }

  const droppedUnknownFields: string[] = [];
  const warnings: string[] = [];

  for (const key of Object.keys(opts.rawInput).sort()) {
    if (!ALLOWED_TOP_LEVEL_KEYS.has(key)) {
      droppedUnknownFields.push(key);
      warnings.push(`dropped-non-allowlisted-field:${key}`);
    }
  }

  const rawFix = opts.rawInput.fixShape;
  if (rawFix && typeof rawFix === 'object' && !Array.isArray(rawFix)) {
    for (const key of Object.keys(rawFix as Record<string, unknown>).sort()) {
      if (!ALLOWED_FIX_SHAPE_KEYS.has(key)) {
        droppedUnknownFields.push(`fixShape.${key}`);
        warnings.push(`dropped-non-allowlisted-field:fixShape.${key}`);
      }
    }
  }

  const templateId = opts.rawInput.templateId;
  const templateVersion = opts.rawInput.templateVersion;
  const stage = opts.rawInput.stage;
  const errorCode = opts.rawInput.errorCode;
  const connector = opts.rawInput.connector ?? null;
  const receiptPassed = opts.rawInput.receiptPassed;

  if (
    typeof templateId !== 'string' ||
    typeof templateVersion !== 'string' ||
    typeof stage !== 'string' ||
    typeof errorCode !== 'string' ||
    (connector !== null && typeof connector !== 'string') ||
    typeof receiptPassed !== 'boolean' ||
    !rawFix ||
    typeof rawFix !== 'object' ||
    Array.isArray(rawFix)
  ) {
    return { exported: false, reason: 'invalid-allowlist-field', droppedUnknownFields, warnings };
  }

  const fixObj = rawFix as Record<string, unknown>;
  const contractPath = fixObj.contractPath;
  const changeKind = fixObj.changeKind;
  const categoryCode = fixObj.categoryCode;

  if (
    typeof contractPath !== 'string' ||
    typeof changeKind !== 'string' ||
    typeof categoryCode !== 'string'
  ) {
    return { exported: false, reason: 'invalid-allowlist-field', droppedUnknownFields, warnings };
  }

  // Secret & canary scan across every candidate string before format validation
  const candidateStrings = [templateId, templateVersion, stage, errorCode, contractPath, changeKind, categoryCode];
  if (connector !== null) candidateStrings.push(connector);
  if (candidateStrings.some(containsSecretOrCanary)) {
    return { exported: false, reason: 'secret-exposure-blocked', droppedUnknownFields, warnings };
  }

  if (
    !SLUG_RE.test(templateId) ||
    !SEMVER_RE.test(templateVersion) ||
    !VALID_STAGES.has(stage as AppDevStage) ||
    !ERROR_CODE_RE.test(errorCode) ||
    (connector !== null && !SLUG_RE.test(connector)) ||
    !CONTRACT_PATH_RE.test(contractPath) ||
    !VALID_CHANGE_KINDS.has(changeKind as FixChangeKind) ||
    !VALID_CATEGORY_CODES.has(categoryCode as FixCategoryCode)
  ) {
    return { exported: false, reason: 'invalid-allowlist-field', droppedUnknownFields, warnings };
  }

  const pattern: CollectiveHealPattern = {
    templateId,
    templateVersion,
    stage: stage as AppDevStage,
    errorCode,
    connector,
    fixShape: {
      contractPath,
      changeKind: changeKind as FixChangeKind,
      categoryCode: categoryCode as FixCategoryCode,
    },
    receiptPassed,
  };

  return {
    exported: true,
    pattern,
    droppedUnknownFields,
    warnings,
  };
}

function patternBucketKey(pattern: CollectiveHealPattern): string {
  return [
    pattern.templateId,
    pattern.templateVersion,
    pattern.stage,
    pattern.errorCode,
    pattern.connector ?? '',
    pattern.fixShape.contractPath,
    pattern.fixShape.changeKind,
    pattern.fixShape.categoryCode,
  ].join('|');
}

export function deriveAnonymousCohortHash(salt: string, appOpaqueId: string): string {
  return createHash('sha256').update(`${salt}:${appOpaqueId}`).digest('hex').slice(0, 24);
}

/**
 * Aggregates opt-in collective healing patterns into k-anonymous statistics.
 * Raw individual patterns are strictly encapsulated (zero raw read API) and pruned after retentionMs.
 */
export class CollectiveHealAggregator {
  readonly #minSampleCount: number;
  readonly #retentionMs: number;
  readonly #samples: CollectiveHealSubmission[] = [];

  constructor(config: CollectiveAggregatorConfig) {
    if (!Number.isInteger(config.minSampleCount) || config.minSampleCount < 1) {
      throw new Error('minSampleCount must be a positive integer');
    }
    if (!Number.isFinite(config.retentionMs) || config.retentionMs <= 0) {
      throw new Error('retentionMs must be positive');
    }
    this.#minSampleCount = config.minSampleCount;
    this.#retentionMs = config.retentionMs;
  }

  ingest(submission: CollectiveHealSubmission): void {
    this.#samples.push(submission);
  }

  pruneExpired(nowMs: number): number {
    const cutoff = nowMs - this.#retentionMs;
    const before = this.#samples.length;
    for (let i = this.#samples.length - 1; i >= 0; i--) {
      if (this.#samples[i]!.submittedAtMs < cutoff) {
        this.#samples.splice(i, 1);
      }
    }
    return before - this.#samples.length;
  }

  queryAnonymousStats(query: {
    readonly optIn: boolean;
    readonly templateId: string;
    readonly errorCode?: string;
    readonly nowMs: number;
  }): CollectiveStatsQueryResult {
    // When user has not opted in, return "통계 없음" (only local knowhow may be used)
    if (!query.optIn) {
      return { status: 'no_stats', label: '통계 없음', stats: [] };
    }

    this.pruneExpired(query.nowMs);

    const groups = new Map<
      string,
      {
        sample: CollectiveHealPattern;
        cohorts: Map<string, boolean>;
      }
    >();

    for (const entry of this.#samples) {
      if (entry.pattern.templateId !== query.templateId) continue;
      if (query.errorCode && entry.pattern.errorCode !== query.errorCode) continue;
      const key = patternBucketKey(entry.pattern);
      let group = groups.get(key);
      if (!group) {
        group = { sample: entry.pattern, cohorts: new Map() };
        groups.set(key, group);
      }
      // Deduplicate by anonymousAppCohortHash so one app cannot spoof k-anonymity
      const prev = group.cohorts.get(entry.anonymousAppCohortHash) ?? false;
      group.cohorts.set(entry.anonymousAppCohortHash, prev || entry.pattern.receiptPassed);
    }

    const stats: AnonymousHealStat[] = [];
    for (const { sample, cohorts } of groups.values()) {
      const distinctApps = cohorts.size;
      if (distinctApps < this.#minSampleCount) continue;
      let passedCount = 0;
      for (const passed of cohorts.values()) {
        if (passed) passedCount++;
      }
      stats.push({
        templateId: sample.templateId,
        templateVersion: sample.templateVersion,
        stage: sample.stage,
        errorCode: sample.errorCode,
        connector: sample.connector,
        fixShape: sample.fixShape,
        distinctApps,
        passedCount,
        passRate: passedCount / distinctApps,
      });
    }

    stats.sort((a, b) => b.passRate - a.passRate || b.distinctApps - a.distinctApps);
    if (stats.length === 0) {
      return { status: 'no_stats', label: '통계 없음', stats: [] };
    }
    return { status: 'ok', label: '통계 있음', stats };
  }
}

export function collectiveStatToKnowhowFragment(
  stat: AnonymousHealStat,
  opts: { readonly verifiedAt: string; readonly expiresAt: string },
): KnowhowFragment {
  const normalizedArgsHash = createHash('sha256')
    .update(`${stat.templateId}:${stat.templateVersion}:${stat.connector ?? 'none'}:${stat.fixShape.contractPath}`)
    .digest('hex')
    .slice(0, 16);
  const id = `collective:${stat.templateId}:${stat.errorCode}:${normalizedArgsHash}`;
  return {
    id,
    target: {
      surface: 'app-dev',
      scope: stat.templateId,
      tool: stat.connector ?? undefined,
      commandClass: stat.stage,
    },
    signature: {
      kind: stat.stage,
      stableCode: stat.errorCode,
      normalizedArgsHash,
    },
    text: `${stat.templateId}@${stat.templateVersion} ${stat.errorCode}: ${stat.fixShape.changeKind} ${stat.fixShape.contractPath} (${stat.fixShape.categoryCode}) — ${stat.passedCount}/${stat.distinctApps} apps passed`,
    kind: 'heuristic',
    source: {
      kind: 'know-candidates',
      path: 'collective-heal/anonymous-stats',
      ref: `${stat.templateId}@${stat.templateVersion}`,
    },
    status: 'verified',
    confidence: stat.passRate,
    verifiedAt: opts.verifiedAt,
    expiresAt: opts.expiresAt,
  };
}
