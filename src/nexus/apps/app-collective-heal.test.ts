// APP-COLLECTIVE-HEAL (0.4.19 · 내부 문서 `app-dev-observe-heal` §5):
// Verifies opt-in enforcement, closed allowlist export (zero raw text / PII / secrets),
// k-anonymous minimum sample gating ("통계 없음" below threshold, dedup per cohort),
// retention pruning, and KnowhowFragment compatibility with src/knowhow/pack.ts.

import { describe, expect, test } from 'bun:test';
import { buildKnowhowPack } from '../../knowhow/pack.js';
import {
  CollectiveHealAggregator,
  collectiveStatToKnowhowFragment,
  deriveAnonymousCohortHash,
  exportCollectiveHealPattern,
} from './app-collective-heal.js';

describe('APP-COLLECTIVE-HEAL (0.4.19): opt-in pattern-only collective healing & anonymous stats', () => {
  test('opt-in disabled exports nothing; opt-in enabled strips non-allowlisted PII/raw fields and blocks secrets/canaries', () => {
    const rawWithPii = {
      templateId: 'tpl-shop',
      templateVersion: '1.2.0',
      stage: 'deploy',
      errorCode: 'GATE_ORIGIN_MISMATCH',
      connector: 'stripe',
      fixShape: {
        contractPath: 'deploy.publicOrigin',
        changeKind: 'replace_value',
        categoryCode: 'ROUTE_BINDING_FIX',
        rawDiffValue: 'https://my-private-domain.example', // must be dropped
      },
      receiptPassed: true,
      errorMessage: 'secret raw stack trace', // must be dropped
      logLines: ['line1', 'line2'], // must be dropped
      appName: 'private-client-app', // must be dropped
      userId: 'usr-12345', // must be dropped
    };

    const off = exportCollectiveHealPattern({ optIn: false, rawInput: rawWithPii });
    expect(off.exported).toBe(false);
    expect(off.reason).toBe('opt-in-disabled');

    const on = exportCollectiveHealPattern({ optIn: true, rawInput: rawWithPii });
    expect(on.exported).toBe(true);
    expect(on.droppedUnknownFields).toEqual([
      'appName',
      'errorMessage',
      'logLines',
      'userId',
      'fixShape.rawDiffValue',
    ]);
    const serialized = JSON.stringify(on.pattern);
    expect(serialized).not.toContain('private-client-app');
    expect(serialized).not.toContain('usr-12345');
    expect(serialized).not.toContain('secret raw stack trace');
    expect(serialized).not.toContain('my-private-domain.example');

    // Canary or secret embedded in an allowlisted field is hard-blocked
    const canaryBlocked = exportCollectiveHealPattern({
      optIn: true,
      rawInput: {
        ...rawWithPii,
        templateId: 'ELN-CANARY-SECRET99',
      },
    });
    expect(canaryBlocked.exported).toBe(false);
    expect(canaryBlocked.reason).toBe('secret-exposure-blocked');
  });

  test('k-anonymous aggregation hides patterns below minSampleCount as "통계 없음", deduplicates per app cohort, prunes expired samples, and feeds KnowhowPack', () => {
    const minSampleCount = 3; // Source: 내부 문서 `app-dev-observe-heal` §5 (k-anonymity threshold test parameter)
    const retentionMs = 86_400_000; // Source: 내부 문서 `app-dev-observe-heal` §5 (retention window test parameter)
    const agg = new CollectiveHealAggregator({ minSampleCount, retentionMs });
    const basePattern = exportCollectiveHealPattern({
      optIn: true,
      rawInput: {
        templateId: 'tpl-shop',
        templateVersion: '1.2.0',
        stage: 'build',
        errorCode: 'CONTRACT_MISSING_FIELD',
        connector: null,
        fixShape: {
          contractPath: 'screens.home.title',
          changeKind: 'add',
          categoryCode: 'CONTRACT_FIELD_FIX',
        },
        receiptPassed: true,
      },
    }).pattern!;

    const nowMs = Date.parse('2026-12-01T12:00:00Z');
    // Same app submitting 5 times still counts as only 1 distinct app -> below threshold
    const cohortA = deriveAnonymousCohortHash('salt-v1', 'app-a');
    for (let i = 0; i < 5; i++) {
      agg.ingest({ anonymousAppCohortHash: cohortA, pattern: basePattern, submittedAtMs: nowMs - 1000 });
    }
    agg.ingest({
      anonymousAppCohortHash: deriveAnonymousCohortHash('salt-v1', 'app-b'),
      pattern: basePattern,
      submittedAtMs: nowMs - 1000,
    });

    const below = agg.queryAnonymousStats({ optIn: true, templateId: 'tpl-shop', nowMs });
    expect(below.status).toBe('no_stats');
    expect(below.label).toBe('통계 없음');
    expect(below.stats).toEqual([]);

    // Adding a 3rd distinct app crosses minSampleCount
    agg.ingest({
      anonymousAppCohortHash: deriveAnonymousCohortHash('salt-v1', 'app-c'),
      pattern: basePattern,
      submittedAtMs: nowMs - 1000,
    });

    // Opt-in OFF still sees "통계 없음"
    const optedOut = agg.queryAnonymousStats({ optIn: false, templateId: 'tpl-shop', nowMs });
    expect(optedOut.status).toBe('no_stats');
    expect(optedOut.label).toBe('통계 없음');

    // Opt-in ON gets aggregated stat
    const visible = agg.queryAnonymousStats({ optIn: true, templateId: 'tpl-shop', nowMs });
    expect(visible.status).toBe('ok');
    expect(visible.stats).toHaveLength(1);
    expect(visible.stats[0]!.distinctApps).toBe(3);
    expect(visible.stats[0]!.passRate).toBe(1);

    // Converts cleanly to KnowhowFragment and retrieves via buildKnowhowPack
    const frag = collectiveStatToKnowhowFragment(visible.stats[0]!, {
      verifiedAt: new Date(nowMs - 3_600_000).toISOString(),
      expiresAt: new Date(nowMs + retentionMs * 30).toISOString(),
    });
    const pack = buildKnowhowPack([frag], {
      target: frag.target,
      signature: frag.signature,
      now: nowMs,
    });
    expect(pack.snippets).toHaveLength(1);
    expect(pack.snippets[0]!.text).toContain('3/3 apps passed');

    // Retention window expiry prunes old samples back to "통계 없음"
    const afterExpiry = agg.queryAnonymousStats({
      optIn: true,
      templateId: 'tpl-shop',
      nowMs: nowMs + retentionMs + 5_000,
    });
    expect(afterExpiry.status).toBe('no_stats');
    expect(afterExpiry.label).toBe('통계 없음');
  });
});
