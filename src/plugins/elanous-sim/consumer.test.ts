// SIM-PRODUCT-TIERS (0.4.9 P1) — Elanous Sim tier gate, pricing non-disclosure, and doc/package consistency tests.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_SIM_ENTITLEMENTS_TABLE,
  DEFAULT_SIM_TIERS_DOC,
  SIM_PRODUCT_TIERS,
  authorizeSimFeature,
  canDiscloseSimPricing,
  createSimTierGate,
  isSimProductTier,
  summarizeSimTier,
  verifySimTierConsistency,
} from './consumer.js';
import type { MembershipResolver } from '../smart-router/consumer.js';
import { createMemberTierStore, memberTierResolver } from '../../members/tier-store.js';

const member = (tier: string | null | undefined): MembershipResolver => ({ currentTier: () => tier });

const FREE_KEYS = [
  'sim.basic_timeline_view',
  'sim.cookbook_recipes',
  'sim.init_from_agent',
  'sim.local_engine',
];

const PRO_ONLY_KEYS = [
  'sim.bus_replay_engine',
  'sim.ci_pr_check',
  'sim.incident_record_replay',
  'sim.llm_cassette_replay',
];

const ADVANCED_ONLY_KEYS = [
  'sim.chaos_fault_library_extended',
  'sim.compliance_audit_export',
  'sim.custom_fault_policy_packs',
  'sim.multi_host_regression_pack',
];

describe('SIM-PRODUCT-TIERS — Elanous Sim tier frame (free / pro / advanced)', () => {
  test('free tier grants local engine + cookbook + init + basic timeline and denies paid features', () => {
    for (const key of FREE_KEYS) {
      expect(authorizeSimFeature(key, member('free')).allowed).toBe(true);
    }
    for (const key of [...PRO_ONLY_KEYS, ...ADVANCED_ONLY_KEYS]) {
      const grant = authorizeSimFeature(key, member('free'));
      expect(grant.allowed).toBe(false);
      expect(grant.reason).toBe('denied');
    }
  });

  test('pro tier adds CI check + record/replay + LLM cassette + bus replay while denying advanced-only features', () => {
    for (const key of [...FREE_KEYS, ...PRO_ONLY_KEYS]) {
      expect(authorizeSimFeature(key, member('pro')).allowed).toBe(true);
    }
    for (const key of ADVANCED_ONLY_KEYS) {
      const grant = authorizeSimFeature(key, member('pro'));
      expect(grant.allowed).toBe(false);
      expect(grant.reason).toBe('denied');
    }
  });

  test('advanced tier grants all features including extended chaos fault library and multi-host packs', () => {
    const summary = summarizeSimTier(member('advanced'));
    expect(summary).not.toBeNull();
    expect(summary!.deniedFeatures).toEqual([]);
    expect(summary!.grantedFeatures).toEqual([...FREE_KEYS, ...PRO_ONLY_KEYS, ...ADVANCED_ONLY_KEYS].sort());
    expect(summary!.retentionDays).toBe(Number.POSITIVE_INFINITY);
  });

  test('monotonicity: free ⊂ pro ⊂ advanced with independent literal expectations', () => {
    const freeGranted = summarizeSimTier(member('free'))!.grantedFeatures;
    const proGranted = summarizeSimTier(member('pro'))!.grantedFeatures;
    const advGranted = summarizeSimTier(member('advanced'))!.grantedFeatures;

    expect(freeGranted).toEqual([...FREE_KEYS].sort());
    expect(proGranted).toEqual([...FREE_KEYS, ...PRO_ONLY_KEYS].sort());
    expect(advGranted).toEqual([...FREE_KEYS, ...PRO_ONLY_KEYS, ...ADVANCED_ONLY_KEYS].sort());

    for (const key of freeGranted) expect(proGranted.includes(key)).toBe(true);
    for (const key of proGranted) expect(advGranted.includes(key)).toBe(true);
    expect(freeGranted.length).not.toBe(proGranted.length);
    expect(proGranted.length).not.toBe(advGranted.length);
  });

  test('fail-closed on missing tier, unknown tier, unknown feature, or missing table', () => {
    expect(authorizeSimFeature('sim.local_engine', member(null)).reason).toBe('missing-tier');
    expect(authorizeSimFeature('sim.local_engine', member('enterprise')).reason).toBe('unknown-tier');
    expect(authorizeSimFeature('sim.unknown_feature', member('advanced')).reason).toBe('unknown-feature');
    expect(authorizeSimFeature('sim.local_engine', member('free'), '/nonexistent/sim-tiers.json').reason).toBe('invalid-table');
    expect(summarizeSimTier(member(null))).toBeNull();
  });

  test('host-owned memberTierStore takes precedence over env fallback', () => {
    const resolver = memberTierResolver(createMemberTierStore({ fixture: 'pro' }), { NODE_ENV: 'test', ELANOUS_ROUTER_TIER: 'advanced' } as NodeJS.ProcessEnv, true);
    const gate = createSimTierGate(resolver);
    expect(gate.review({ featureKey: 'sim.ci_pr_check' }).allowed).toBe(true);
    expect(gate.review({ featureKey: 'sim.chaos_fault_library_extended' })).toEqual({
      allowed: false,
      reason: 'sim.chaos_fault_library_extended:denied',
    });
  });

  test('pricing disclosure remains locked until an explicit decision ID is recorded', () => {
    const verdict = canDiscloseSimPricing();
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toBe('pricing-undecided');
    expect(verdict.decisionId).toBeNull();

    const tableRaw = readFileSync(DEFAULT_SIM_ENTITLEMENTS_TABLE, 'utf8');
    const docRaw = readFileSync(DEFAULT_SIM_TIERS_DOC, 'utf8');
    const consumerRaw = readFileSync(join(import.meta.dir, 'consumer.ts'), 'utf8');
    const priceLeakRe = /(?:\$\s?\d|₩\s?\d|\d[\d,]*\s*원)/;
    expect(priceLeakRe.test(tableRaw)).toBe(false);
    expect(priceLeakRe.test(docRaw)).toBe(false);
    expect(priceLeakRe.test(consumerRaw)).toBe(false);
    expect(tableRaw).toContain('"pricingStatus": "undecided"');
  });

  test('verifySimTierConsistency passes on repository table + doc and catches drift or leaked pricing', () => {
    const live = verifySimTierConsistency();
    expect(live.ok).toBe(true);
    expect(live.issues).toEqual([]);
    expect(live.tableFeatureKeys).toEqual(live.docFeatureKeys);

    const scratch = mkdtempSync(join(tmpdir(), 'sim-product-tiers-'));
    try {
      const driftedDoc = join(scratch, 'doc.md');
      writeFileSync(driftedDoc, '# Drift\n`free` `pro` `advanced`\n`sim.local_engine`\n', 'utf8');
      const driftResult = verifySimTierConsistency({ docPath: driftedDoc });
      expect(driftResult.ok).toBe(false);
      expect(driftResult.issues.includes('doc-missing-feature:sim.ci_pr_check')).toBe(true);

      const leakedDoc = join(scratch, 'leaked.md');
      const currencyWord = ['$', '49'].join('');
      writeFileSync(leakedDoc, readFileSync(DEFAULT_SIM_TIERS_DOC, 'utf8') + `\nPrice: ${currencyWord}\n`, 'utf8');
      const leakResult = verifySimTierConsistency({ docPath: leakedDoc });
      expect(leakResult.ok).toBe(false);
      expect(leakResult.issues.includes('pricing-leaked-in-doc')).toBe(true);

      const decidedTable = join(scratch, 'decided.json');
      const parsed = JSON.parse(readFileSync(DEFAULT_SIM_ENTITLEMENTS_TABLE, 'utf8')) as Record<string, unknown>;
      parsed.pricingStatus = 'decided';
      parsed.pricingDecisionId = 'DEC-SIM-TIERS-001';
      writeFileSync(decidedTable, JSON.stringify(parsed, null, 2), 'utf8');
      const approved = canDiscloseSimPricing(decidedTable);
      expect(approved.allowed).toBe(true);
      expect(approved.reason).toBe('approved');
      expect(approved.decisionId).toBe('DEC-SIM-TIERS-001');
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  test('isSimProductTier accepts only free / pro / advanced', () => {
    for (const tier of SIM_PRODUCT_TIERS) expect(isSimProductTier(tier)).toBe(true);
    for (const bad of [null, undefined, '', 'team', 'enterprise']) {
      expect(isSimProductTier(bad)).toBe(false);
    }
  });
});
