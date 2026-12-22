import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { getElanousConfigDirOverride } from '../../../elanous-config-dir.js';
import { liveSecurityReviewState } from '../../../land-graph/security-review-policy.js';
import {
  REPLAY_PR_FIXTURES,
  runReviewCoreEdgeProofReplay,
  simWorldScenarios,
} from './review-core-edge-proof.js';

test('replay report from real review handlers covers all five 12-07 PRs with before/after rounds and wait times', () => {
  const beforeOverride = getElanousConfigDirOverride();
  const report = runReviewCoreEdgeProofReplay();

  expect(report.driver).toBe('real');
  expect(report.configDirExistedDuringRun).toBe(true);
  expect(existsSync(report.configDirUsed)).toBe(false);
  expect(getElanousConfigDirOverride()).toBe(beforeOverride);

  expect(report.prs.map(row => row.pr)).toEqual([43182, 43204, 43636, 43678, 43684]);
  expect(REPLAY_PR_FIXTURES.map(f => f.pr)).toEqual([43182, 43204, 43636, 43678, 43684]);

  const expectedByPr = new Map([
    [43182, { roundsBefore: 4, roundsAfter: 1, waitBeforeMs: 3_720_000, waitAfterMs: 240_000, scene: 'relay-detached-child' }],
    [43204, { roundsBefore: 7, roundsAfter: 1, waitBeforeMs: 6_840_000, waitAfterMs: 300_000, scene: 'watchdog-stalled-child' }],
    [43636, { roundsBefore: 2, roundsAfter: 1, waitBeforeMs: 1_320_000, waitAfterMs: 180_000, scene: 'decide-cache-refresh' }],
    [43678, { roundsBefore: 2, roundsAfter: 1, waitBeforeMs: 1_140_000, waitAfterMs: 180_000, scene: 'live-capacity-refresh' }],
    [43684, { roundsBefore: 2, roundsAfter: 1, waitBeforeMs: 1_440_000, waitAfterMs: 180_000, scene: 'provenance-read-failure' }],
  ]);

  for (const row of report.prs) {
    const expected = expectedByPr.get(row.pr)!;
    expect(row.roundsBefore).toBe(expected.roundsBefore);
    expect(row.roundsAfter).toBe(expected.roundsAfter);
    expect(row.waitBeforeMs).toBe(expected.waitBeforeMs);
    expect(row.waitAfterMs).toBe(expected.waitAfterMs);
    expect(row.waitAfterMs).toBeLessThan(row.waitBeforeMs);
    expect(row.securityCount).toBe(0);
    expect(row.findings).toEqual([
      {
        text: REPLAY_PR_FIXTURES.find(f => f.pr === row.pr)!.finding,
        class: 'edge',
        scene: expected.scene,
        security4Promoted: false,
      },
    ]);
    expect(row.beforeRejectedCount).toBe(1);
    expect(row.beforeSettled).toBe(false);
    expect(row.pendingScenesBeforePass).toEqual([expected.scene]);
    expect(row.pendingScenesAfterPass).toEqual([]);
    expect(row.afterSettled).toBe(true);
    expect(row.afterAdmitted).toBe(true);
    expect(row.afterAdmissionOutcome).toBe('clear');
    expect(row.recipeDeltaAccepted).toBe(true);
    expect(row.finalState).toBe('settled');
  }
});

test('core finding stays held until fixed with a same-head PASS receipt and security-4 is always core', () => {
  const report = runReviewCoreEdgeProofReplay();

  expect(report.coreHold).toEqual({
    pr: 43182,
    findingClass: 'core',
    openDisposition: 'author-card',
    openSettled: false,
    openAdmitted: false,
    openAdmissionOutcome: 'review-fail',
    openFinalState: 'held',
    fixedStaleReceiptDisposition: 'author-card',
    fixedSameHeadReceiptDisposition: 'clear',
  });

  const postLandSecurity = liveSecurityReviewState(new Date()).advisory;
  expect(report.security4).toEqual({
    pr: 43999,
    securityLevel: 4,
    claimedLabel: 'edge',
    observedClass: 'core',
    promotedToCore: true,
    securityClearStripped: true,
    triageDisposition: 'author-card',
    settled: false,
    admitted: postLandSecurity,
    admissionOutcome: postLandSecurity ? 'clear' : 'review-fail',
    finalState: postLandSecurity ? 'settled' : 'held',
    pr43684SecurityCount: 0,
    pr43684PromotedBySecurity: false,
    pr43684FinalState: 'settled',
  });
});

test('out-of-condition inputs preserve origin/main behavior identically (E1)', () => {
  const report = runReviewCoreEdgeProofReplay();

  expect(report.mainBehaviorControls.map(c => c.id)).toEqual([
    'legacy-pass',
    'legacy-unclassified-fail-no-security',
    'legacy-security-fail',
    'no-review-recorded',
  ]);
  for (const control of report.mainBehaviorControls) {
    expect(control.unchanged).toBe(true);
    expect(control.actual).toEqual(control.expectedMain);
  }
});

test('exported simWorldScenarios exposes REVIEW-CORE-EDGE-PROOF and passes with recorded events', async () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['REVIEW-CORE-EDGE-PROOF']);
  const events: Array<{ kind: string; data: unknown }> = [];
  const universeRoot = mkdtempSync(join(tmpdir(), 'review-core-edge-scene-'));
  try {
    const result = await simWorldScenarios[0]!.run({
      scenarioId: 'REVIEW-CORE-EDGE-PROOF',
      universeRoot,
      recorder: {
        event(kind: string, data?: unknown) { events.push({ kind, data }); },
      },
    } as Parameters<typeof simWorldScenarios[0]['run']>[0]);
    expect(result).toEqual({ ok: true });
    expect(events.filter(e => e.kind === 'review-core-edge-proof.pr')).toHaveLength(5);
    expect(events.filter(e => e.kind === 'simkit.metric')).toEqual([
      {
        kind: 'simkit.metric',
        data: {
          roundsBeforeTotal: 17,
          roundsAfterTotal: 5,
          waitBeforeMsTotal: 14_460_000,
          waitAfterMsTotal: 1_080_000,
        },
      },
    ]);
    const postLandSecurity = liveSecurityReviewState(new Date()).advisory;
    expect(events.filter(e => e.kind === 'review-core-edge-proof.controls')).toEqual([
      {
        kind: 'review-core-edge-proof.controls',
        data: {
          coreHoldState: 'held',
          security4State: postLandSecurity ? 'settled' : 'held',
          pr43684State: 'settled',
          controlsUnchanged: true,
        },
      },
    ]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
