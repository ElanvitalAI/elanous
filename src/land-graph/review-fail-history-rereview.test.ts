// REVIEW-FAIL-HISTORY-CORE-REREVIEW (0.4.19 P1 · 대표 12-18 12:5x 결정 B) — the rule's parser, path classifier and need (pure).
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAIL_HISTORY_REREVIEW_CODE, LAND_REVIEW_HOLD_POLICY_FILE, createLiveReviewHold, failHistoryCoreHit, failHistoryRereviewNeed, parseReviewHoldPolicy, reviewAdmission, type ReviewRecord } from './review-hold.js';

const shipped = readFileSync(LAND_REVIEW_HOLD_POLICY_FILE, 'utf8');
const policy = parseReviewHoldPolicy(shipped);
const RULE = /( {2}fail_history_rereview:\n)( {4}\S.*\n)+/;
const withRule = (body: string) => parseReviewHoldPolicy(shipped.replace(RULE, `$1${body}`));
const fail = (head: string): ReviewRecord => ({ head, verdict: 'FAIL', reviewer: 'terra', at: '2026-12-18T03:00:00Z', security: 0, must: 1 });

describe('REVIEW-FAIL-HISTORY-CORE-REREVIEW policy', () => {
  test('the shipped policy names the three existing path tables and clear_scope own-diff', () => {
    expect(policy.failHistoryRereview).toEqual({ pathSets: ['security4', 'gate_code', 'review_core'], clearScope: 'own-diff' });
  });
  test('an unknown path set or clear scope is refused (no silent widening)', () => {
    expect(() => withRule('    path_sets: [security4, docs]\n    clear_scope: own-diff\n')).toThrow(/unknown: docs/);
    expect(() => withRule('    path_sets: [security4]\n    clear_scope: exact\n')).toThrow(/clear_scope/);
    expect(() => withRule('    path_sets: []\n    clear_scope: head\n')).toThrow(/path_sets/);
    expect(withRule('    path_sets: [gate_code]\n    clear_scope: head\n').failHistoryRereview).toEqual({ pathSets: ['gate_code'], clearScope: 'head' });
  });
});

describe('failHistoryCoreHit', () => {
  test('each set reads its own table · edge paths are null · empty list fails closed', () => {
    expect(failHistoryCoreHit(['src/auth/x.ts'], policy)).toBe('security4:auth:src/auth/x.ts');
    expect(failHistoryCoreHit(['src/land-graph/plan.ts'], policy)).toBe('gate_code:src/land-graph/plan.ts');
    expect(failHistoryCoreHit(['src/harness/run.ts'], policy)).toBe('review_core:src/harness/run.ts');
    expect(failHistoryCoreHit(['.\\src\\harness\\run.ts'], policy)).toBe('review_core:src/harness/run.ts');
    expect(failHistoryCoreHit(['apps/desktop/src/x.ts', 'docs/a.md'], policy)).toBeNull();
    expect(failHistoryCoreHit([], policy)).toBe('files unknown (fail closed)');
  });
});

describe('failHistoryRereviewNeed', () => {
  const H0 = 'a'.repeat(40); const H1 = 'b'.repeat(40);
  test('binds only with a FAIL on ANOTHER head and a core / security path', () => {
    expect(failHistoryRereviewNeed({ head: H1, files: ['src/harness/run.ts'], reviews: [fail(H0)] }, policy)).toStartWith(FAIL_HISTORY_REREVIEW_CODE);
    expect(failHistoryRereviewNeed({ head: H1, files: ['apps/desktop/x.ts'], reviews: [fail(H0)] }, policy)).toBeNull();
    expect(failHistoryRereviewNeed({ head: H1, files: ['src/harness/run.ts'], reviews: [fail(H1)] }, policy)).toBeNull();
    expect(failHistoryRereviewNeed({ head: H1, files: ['src/harness/run.ts'], reviews: [{ ...fail(H0), verdict: 'pass' }] }, policy)).toBeNull();
    expect(failHistoryRereviewNeed({ head: H1, files: ['src/harness/run.ts'], reviews: [fail(H0)] }, { ...policy, failHistoryRereview: null })).toBeNull();
  });
});

test('the real admission door holds an unreviewed new head after an open core failure', () => {
  const admission = reviewAdmission({
    pr: 52783, head: 'b'.repeat(40), title: 'fix: review hold', labels: [], files: ['src/land-graph/plan.ts'], landHold: null,
    pregateSecurity: { status: 'LIGHT_PASS_NOT_FULL_GATE', candidates: 0 }, postLand: true,
    reviews: [{ ...fail('a'.repeat(40)), proof: { findings: [{ text: 'A core defect remains', class: 'core' }] } }], waivers: [],
    carries: () => ({ same: false, unmeasured: false, reason: 'new diff' }),
  }, policy);
  expect(admission).toMatchObject({ admit: false, cls: 'review-required', openCore: true });
  expect(admission.why).toContain('FAIL-HISTORY-CORE-REREVIEW: core fix awaiting delta verdict');
});

test('awaitsSecondReading: the same decision, asked without its writes — the repaired head yes · a held one, a read one and the failed head itself no', () => {
  const root = mkdtempSync(join(tmpdir(), 'second-reading-'));
  try {
    const failed = 'a'.repeat(40); const repaired = 'b'.repeat(40); const read = 'c'.repeat(40);
    mkdirSync(join(root, 'review-results'));
    const save = (head: string, verdict: string, at: string, findings: unknown[]) => writeFileSync(join(root, 'review-results', `pr-52783-${head.slice(0, 12)}.json`),
      JSON.stringify({ pr: '52783', headCommit: head, reviewed: true, verdict, at, reviewer: 'terra', model: 'gpt-6.1-terra', securityFindings: [], findings, mustFix: findings.map(f => (f as { text: string }).text) }));
    save(failed, 'fail', '2026-12-30T03:00:00Z', [{ text: 'A core defect remains', class: 'core' }]);
    const writes: string[] = [];
    const hold = createLiveReviewHold({ stateRoot: root, configRoot: root, accept: () => true, policy: () => policy, postLand: () => true,
      carries: () => ({ same: false, unmeasured: false, reason: 'new diff' }), onPostCheck: () => { writes.push('post-check'); } });
    const pr = (head: string, title = 'fix: the defect') => ({ number: 52783, head, title, labels: [], files: ['src/land-graph/plan.ts'] });
    expect(hold.awaitsSecondReading(pr(repaired), null)).toBe(true);
    expect(hold.admission(pr(repaired), null, null)).toMatchObject({ admit: false, cls: 'review-required', openCore: true });
    expect(hold.awaitsSecondReading(pr(repaired), 'OP reads it')).toBe(false);
    expect(hold.awaitsSecondReading(pr(failed), null)).toBe(false);
    save(read, 'pass', '2026-12-30T05:00:00Z', []);
    expect(hold.awaitsSecondReading(pr(read), null)).toBe(false);
    expect(writes).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
