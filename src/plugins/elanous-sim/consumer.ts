// SIM-PRODUCT-TIERS (0.4.9 P1) — Elanous Sim product tier gate & doc/package consistency verifier.
//
// Follows the exact same tier frame as Smart Router (plugins/smart-router/entitlements.json):
//   tiers: free / pro / advanced
//   canonical data: plugins/elanous-sim/entitlements.json
//   product doc:    내부 문서 `PRODUCT-elanous-sim-tiers`
//
// Pricing non-disclosure contract:
//   pricingStatus stays 'undecided' and pricingDecisionId stays null until an explicit owner
//   decision ID is recorded. No currency or price literals may appear in table, docs, or code.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkPluginFeature, type FeatureGrant } from '../core/feature-entitlements.js';
import { paidPlansOpen } from '../../members/paid-plans.js';
import { openToEveryone, type MembershipResolver } from '../smart-router/consumer.js';

export const SIM_PRODUCT_TIERS = ['free', 'pro', 'advanced'] as const;
export type SimProductTier = (typeof SIM_PRODUCT_TIERS)[number];

export function isSimProductTier(value: string | null | undefined): value is SimProductTier {
  return value === 'free' || value === 'pro' || value === 'advanced';
}

export const DEFAULT_SIM_ENTITLEMENTS_TABLE = join(import.meta.dir, '../../../plugins/elanous-sim/entitlements.json');
export const DEFAULT_SIM_TIERS_DOC = join(import.meta.dir, '../../../docs/PRODUCT-elanous-sim-tiers.md');

export interface SimEntitlementsTable {
  readonly schemaVersion: 1;
  readonly product: string;
  readonly policy: 'deny-unlisted-and-unresolved';
  readonly pricingStatus: 'undecided' | 'decided';
  readonly pricingDecisionId: string | null;
  readonly tiers: readonly string[];
  readonly retentionDays: Readonly<Record<SimProductTier, number | null>>;
  readonly features: ReadonlyArray<{
    readonly key: string;
    readonly description: string;
    readonly grant: Readonly<Record<string, boolean>>;
  }>;
}

export interface SimTierSummary {
  readonly tier: SimProductTier;
  readonly grantedFeatures: readonly string[];
  readonly deniedFeatures: readonly string[];
  readonly retentionDays: number;
  readonly pricingStatus: string;
  readonly pricingDisclosed: boolean;
}

export interface SimPricingDisclosureVerdict {
  readonly allowed: boolean;
  readonly pricingStatus: string;
  readonly decisionId: string | null;
  readonly reason: 'approved' | 'pricing-undecided' | 'missing-decision-id' | 'invalid-table';
}

export interface SimTierConsistencyResult {
  readonly ok: boolean;
  readonly issues: readonly string[];
  readonly tableFeatureKeys: readonly string[];
  readonly docFeatureKeys: readonly string[];
}

const PRICE_PATTERN = /(?:\$\s?\d|₩\s?\d|\b(?:USD|KRW)\s?\d|\d[\d,]*\s*원)/i;
const DOC_FEATURE_KEY_PATTERN = /`(sim\.[a-z0-9_]+)`/g;

function readEntitlementsTable(tablePath: string): SimEntitlementsTable | null {
  try {
    const parsed = JSON.parse(readFileSync(tablePath, 'utf8')) as Partial<SimEntitlementsTable>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (parsed.schemaVersion !== 1 || parsed.policy !== 'deny-unlisted-and-unresolved') return null;
    if (!Array.isArray(parsed.tiers) || !Array.isArray(parsed.features)) return null;
    return parsed as SimEntitlementsTable;
  } catch {
    return null;
  }
}

/** Fail-closed feature authorization against plugins/elanous-sim/entitlements.json. */
export function authorizeSimFeature(
  feature: string,
  member: MembershipResolver,
  tablePath = DEFAULT_SIM_ENTITLEMENTS_TABLE,
): FeatureGrant {
  try {
    const table = JSON.parse(readFileSync(tablePath, 'utf8'));
    const grant = checkPluginFeature(table, feature, member.currentTier());
    if (grant.allowed || grant.reason === 'invalid-table' || grant.reason === 'unknown-feature') return grant;
    return openToEveryone(member, table.features.find((row: { key: string }) => row.key === feature)) ? { allowed: true, reason: 'granted' } : grant;
  } catch {
    return { allowed: false, reason: 'invalid-table' };
  }
}

/** Resolve host-supplied membership tier via ELANOUS_SIM_TIER fallback to free (fail-closed). */
export function envSimMembershipResolver(env: NodeJS.ProcessEnv = process.env): MembershipResolver {
  return { currentTier: () => env.ELANOUS_SIM_TIER ?? env.ELANOUS_ROUTER_TIER ?? 'free', paidOpen: paidPlansOpen() };
}

/** Pricing disclosure gate — closed until pricingStatus==='decided' with a non-empty pricingDecisionId. */
export function canDiscloseSimPricing(tablePath = DEFAULT_SIM_ENTITLEMENTS_TABLE): SimPricingDisclosureVerdict {
  const table = readEntitlementsTable(tablePath);
  if (!table) {
    return { allowed: false, pricingStatus: 'unknown', decisionId: null, reason: 'invalid-table' };
  }
  const decisionId = typeof table.pricingDecisionId === 'string' && table.pricingDecisionId.trim().length > 0
    ? table.pricingDecisionId.trim()
    : null;
  if (table.pricingStatus !== 'decided') {
    return { allowed: false, pricingStatus: String(table.pricingStatus ?? 'undecided'), decisionId, reason: 'pricing-undecided' };
  }
  if (!decisionId) {
    return { allowed: false, pricingStatus: 'decided', decisionId: null, reason: 'missing-decision-id' };
  }
  return { allowed: true, pricingStatus: 'decided', decisionId, reason: 'approved' };
}

/** Summarize granted/denied features and retention limit for a resolved member tier. */
export function summarizeSimTier(
  member: MembershipResolver,
  tablePath = DEFAULT_SIM_ENTITLEMENTS_TABLE,
): SimTierSummary | null {
  const tier = member.currentTier();
  if (!isSimProductTier(tier)) return null;
  const table = readEntitlementsTable(tablePath);
  if (!table) return null;
  const grantedFeatures: string[] = [];
  const deniedFeatures: string[] = [];
  for (const row of table.features) {
    if (row.grant[tier] === true || openToEveryone(member, row)) grantedFeatures.push(row.key);
    else deniedFeatures.push(row.key);
  }
  grantedFeatures.sort();
  deniedFeatures.sort();
  const rawRetention = table.retentionDays?.[tier];
  const retentionDays = member.paidOpen !== false && typeof rawRetention === 'number' ? rawRetention : Number.POSITIVE_INFINITY;
  const pricing = canDiscloseSimPricing(tablePath);
  return {
    tier,
    grantedFeatures,
    deniedFeatures,
    retentionDays,
    pricingStatus: pricing.pricingStatus,
    pricingDisclosed: pricing.allowed,
  };
}

/** Verify package entitlements table and product tier documentation stay aligned and price-free while undecided. */
export function verifySimTierConsistency(options: {
  readonly tablePath?: string;
  readonly docPath?: string;
} = {}): SimTierConsistencyResult {
  const tablePath = options.tablePath ?? DEFAULT_SIM_ENTITLEMENTS_TABLE;
  const docPath = options.docPath ?? DEFAULT_SIM_TIERS_DOC;
  const issues: string[] = [];

  let tableRaw = '';
  let docRaw = '';
  try {
    tableRaw = readFileSync(tablePath, 'utf8');
  } catch {
    issues.push('missing-entitlements-table');
  }
  try {
    docRaw = readFileSync(docPath, 'utf8');
  } catch {
    issues.push('missing-tiers-doc');
  }

  const table = readEntitlementsTable(tablePath);
  if (!table) {
    issues.push('invalid-entitlements-table');
    return { ok: false, issues, tableFeatureKeys: [], docFeatureKeys: [] };
  }

  // 1) Tier frame parity with Smart Router: free / pro / advanced.
  const tiersMatch = table.tiers.length === SIM_PRODUCT_TIERS.length
    && SIM_PRODUCT_TIERS.every((tier, idx) => table.tiers[idx] === tier);
  if (!tiersMatch) {
    issues.push('tier-frame-mismatch');
  }

  // 2) Monotonicity: free ⊆ pro ⊆ advanced.
  for (const row of table.features) {
    if (row.grant.free === true && row.grant.pro !== true) {
      issues.push(`non-monotonic-free-to-pro:${row.key}`);
    }
    if (row.grant.pro === true && row.grant.advanced !== true) {
      issues.push(`non-monotonic-pro-to-advanced:${row.key}`);
    }
  }

  // 3) Doc <-> package feature key 1:1 parity.
  const tableFeatureKeys = table.features.map((row) => row.key).sort();
  const docKeySet = new Set<string>();
  for (const match of docRaw.matchAll(DOC_FEATURE_KEY_PATTERN)) {
    const key = match[1];
    if (key) docKeySet.add(key);
  }
  const docFeatureKeys = [...docKeySet].sort();

  for (const key of tableFeatureKeys) {
    if (!docKeySet.has(key)) issues.push(`doc-missing-feature:${key}`);
  }
  const tableKeySet = new Set(tableFeatureKeys);
  for (const key of docFeatureKeys) {
    if (!tableKeySet.has(key)) issues.push(`table-missing-feature:${key}`);
  }

  // 4) Tier labels documented in product doc.
  for (const tier of SIM_PRODUCT_TIERS) {
    if (!docRaw.includes(`\`${tier}\``)) {
      issues.push(`doc-missing-tier-label:${tier}`);
    }
  }

  // 5) Pricing non-disclosure enforcement while pricingStatus !== 'decided'.
  const pricing = canDiscloseSimPricing(tablePath);
  if (!pricing.allowed) {
    if (PRICE_PATTERN.test(tableRaw)) issues.push('pricing-leaked-in-table');
    if (PRICE_PATTERN.test(docRaw)) issues.push('pricing-leaked-in-doc');
  }

  return {
    ok: issues.length === 0,
    issues,
    tableFeatureKeys,
    docFeatureKeys,
  };
}

/** Reusable Elanous Sim tier gate matching Smart Router's createSmartRouterTierGate contract. */
export function createSimTierGate(member: MembershipResolver, tablePath = DEFAULT_SIM_ENTITLEMENTS_TABLE) {
  return {
    name: 'elanous-sim-tiers',
    review(context: { readonly featureKey: string }): { readonly allowed: boolean; readonly reason: string | null } {
      const grant = authorizeSimFeature(context.featureKey, member, tablePath);
      if (grant.allowed) return { allowed: true, reason: null };
      return { allowed: false, reason: `${context.featureKey}:${grant.reason}` };
    },
  };
}
