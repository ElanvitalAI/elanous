import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendSecurityFu, assessChange, checkHitsFromWhy, comparePostLandCandidates, inSecurityWindow, loadSecurityFuPolicy, readSecurityFuQueue, scorePostLandReview, type SecurityFuRow } from './post-land-security-fu.js';

test('scores security findings by class and count within the unit interval', () => {
  const { weights, threshold } = loadSecurityFuPolicy();
  expect(threshold).toBe(0.6);
  const score = (...securityFindings: string[]) => scorePostLandReview({ securityFindings }, weights);
  expect(score()).toBe(0);
  expect(score('uncategorized')).toBe(0.5);
  expect(score('uncategorized', 'another finding')).toBe(0.75);
  expect(score('uncategorized', 'uncategorized')).toBe(0.5);
  expect(score('auth: missing guard', 'auth: bypassed check')).toBe(1);
  expect(score('secret-leak: token in log')).toBe(1);
  expect(score('class:destructive')).toBeCloseTo(0.8);
  expect(score('unauth-remote: unchecked call')).toBeCloseTo(0.8);
});

test('reads the configured threshold, weights and ledger', () => {
  const root = mkdtempSync(join(tmpdir(), 'security-fu-policy-'));
  try {
    const file = join(root, 'policy.yaml');
    writeFileSync(file, 'post_land_review:\n  score_threshold: 0.9\n  score_weights:\n    auth: 0.7\n  fu_ledger: land-graph/custom.jsonl\n');
    const cfg = loadSecurityFuPolicy(file);
    expect([cfg.threshold, cfg.weights.auth, cfg.ledger]).toEqual([0.9, 0.7, 'land-graph/custom.jsonl']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('reads open FUs in descending score and deduplicates retries', () => {
  const root = mkdtempSync(join(tmpdir(), 'security-fu-'));
  try {
    const row: SecurityFuRow = {
      at: '2026-12-07T12:00:00Z', pr: 1, head: 'a'.repeat(40), score: 0.75,
      findingsRef: '1@' + 'a'.repeat(40), owner: 'author', cc: 'OP', state: 'open',
    };
    appendSecurityFu(root, row);
    appendSecurityFu(root, { ...row, pr: 2, findingsRef: '2@' + row.head, score: 1 });
    appendSecurityFu(root, row);
    expect(readSecurityFuQueue(root).map(({ pr, score }) => [pr, score])).toEqual([[2, 1], [1, 0.75]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// SECURITY-REVIEW-POST-LAND-ALIGN (대표 12-09 14:5x «하루 두 번 돌릴 때 외에는 체크만»): the windows, the FU owner and the why-check parser.
test('twice-daily KST windows · fu owner · check hits from a landed why', () => {
  const cfg = loadSecurityFuPolicy();
  expect([cfg.windowsKst.length, cfg.fuOwner]).toEqual([2, 'TC']);
  const at = (iso: string) => inSecurityWindow(new Date(iso), ['02:00', '14:00'], 120);
  expect([at('2026-12-09T02:00:00+09:00'), at('2026-12-09T03:59:00+09:00'), at('2026-12-09T04:00:00+09:00')]).toEqual([true, true, false]);
  expect([at('2026-12-09T13:59:00+09:00'), at('2026-12-09T15:30:00+09:00'), at('2026-12-09T21:48:00+09:00')]).toEqual([false, true, false]);
  expect(inSecurityWindow(new Date('2026-12-09T00:30:00+09:00'), ['23:30'], 90)).toBe(true); // crosses midnight
  expect(checkHitsFromWhy('same-head receipt r · focused 9/0 · security-4 auth:src/oauth/a.ts, secret:src/secret/b.ts · terra none · security-review: skipped (x)'))
    .toEqual(['auth:src/oauth/a.ts', 'secret:src/secret/b.ts']);
  expect(checkHitsFromWhy('same-head receipt r · security-4 terra pass')).toEqual([]);
  expect(checkHitsFromWhy(undefined)).toEqual([]);
});

test('assesses change kind, lines, unmeasured state, and orders FU queue within the same class score', () => {
  const cfg = loadSecurityFuPolicy();
  expect(cfg.changeKindRank).toEqual({ code: 3, policy: 2, test: 1, 'rename-only': 0 });
  const unmeasured = assessChange(['auth:src/oauth/a.ts'], undefined, cfg);
  expect([unmeasured.kind, unmeasured.lines, unmeasured.unmeasured, unmeasured.renameOnly, unmeasured.hitFiles]).toEqual(['code', null, true, false, 1]);
  const renamed = assessChange(['auth:src/oauth/old.ts'], [{ path: 'src/sim/new.ts', oldPath: 'src/oauth/old.ts', added: 0, deleted: 0, renamed: true }], cfg);
  expect([renamed.kind, renamed.lines, renamed.unmeasured, renamed.renameOnly, renamed.hitFiles]).toEqual(['rename-only', 0, false, true, 1]);
  const bigCode = assessChange(['auth:src/oauth/b.ts', 'auth:src/oauth/c.ts'], [
    { path: 'src/oauth/b.ts', added: 30, deleted: 10, renamed: false },
    { path: 'src/oauth/c.ts', added: 5, deleted: 5, renamed: false },
  ], cfg);
  expect([bigCode.kind, bigCode.lines, bigCode.unmeasured, bigCode.renameOnly, bigCode.hitFiles]).toEqual(['code', 50, false, false, 2]);
  const smallCode = assessChange(['auth:src/oauth/d.ts'], [{ path: 'src/oauth/d.ts', added: 3, deleted: 2, renamed: false }], cfg);

  const ordered = [
    { pr: 1, score: 1, change: renamed },
    { pr: 2, score: 1, change: smallCode },
    { pr: 3, score: 1, change: bigCode },
    { pr: 4, score: 1, change: unmeasured },
  ].sort((a, b) => comparePostLandCandidates(a, b, cfg.changeKindRank));
  expect(ordered.map(c => c.pr)).toEqual([4, 3, 2, 1]);

  const root = mkdtempSync(join(tmpdir(), 'security-fu-change-'));
  try {
    const base: SecurityFuRow = {
      at: '2026-12-22T02:00:00Z', pr: 1, head: 'a'.repeat(40), score: 1,
      findingsRef: '1@' + 'a'.repeat(40), owner: 'TC', cc: 'OP', state: 'open',
    };
    appendSecurityFu(root, { ...base, pr: 10, changeKind: 'rename-only', changedLines: 0, hitFiles: 1 });
    appendSecurityFu(root, { ...base, pr: 11, changeKind: 'code', changedLines: 5, hitFiles: 1 });
    appendSecurityFu(root, { ...base, pr: 12, changeKind: 'code', changedLines: 50, hitFiles: 2 });
    appendSecurityFu(root, { ...base, pr: 13, changeKind: 'code', changedLines: '미측정', hitFiles: 1 });
    expect(readSecurityFuQueue(root, cfg).map(r => r.pr)).toEqual([13, 12, 11, 10]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
