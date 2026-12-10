// LAND-CAPACITY-AUTOSCALE ⑤ — a reviewer on a failure streak leaves the mix for a while (uses.yaml review.blocked.failure_streak).
// Literal expectations (OPS-RULES 11) — the 12-02 gemini-acp rows (failed=failed · overload false), not built from the product.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { parse } from 'yaml';
import { decideReviewer, loadReviewMixPolicy, reviewFailureStreaks, type ReviewSignals } from './index.js';
import { liveReviewFailureBlocks } from './live.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, recordReviewResult, requestReview } from '../stage-ledger/review.js';

const policy = loadReviewMixPolicy();
const ok: ReviewSignals = { codexLevel: 'L0', grokUsable: true, geminiBlocked: null, claude: { account: 'a', home: '/h/a', looked: [], unmeasured: false } };
const T = Date.parse('2026-12-02T06:28:26.724Z');
const oneMinute = 60_000; // 출처: 내부 문서 `OP-PHASE` §5 (one minute in ms · unit)
const rows = [
  { reviewer: 'gemini-acp', at: T - 36 * oneMinute, failed: true, overload: false },
  { reviewer: 'claude-acp', at: T - 30 * oneMinute, failed: false, overload: false },
  { reviewer: 'gemini-acp', at: T - 24 * oneMinute, failed: true, overload: false },
  { reviewer: 'terra', at: T - 20 * oneMinute, failed: true, overload: true },
  { reviewer: 'terra', at: T - 15 * oneMinute, failed: true, overload: true },
  { reviewer: 'terra', at: T - 10 * oneMinute, failed: true, overload: true },
  { reviewer: 'gemini-acp', at: T, failed: true, overload: false },
];

test('the policy carries the streak rule (runs 3 · 60 min)', () => {
  expect(policy.failureStreak).toEqual({ runs: 3, blockMin: 60 });
});

test('three failed gemini-acp runs in a row → out 60 min after the last · overloads never count · a success breaks the streak', () => {
  const s = { runs: 3, blockMin: 60 };
  expect(reviewFailureStreaks(rows, s, T + 5 * oneMinute)).toEqual({ 'gemini-acp': '3 failed runs in a row (last 2026-12-02T06:28:26.724Z) — out 60 min' });
  expect(reviewFailureStreaks(rows, s, T + 61 * oneMinute)).toEqual({});
  expect(reviewFailureStreaks([...rows, { reviewer: 'gemini-acp', at: T + oneMinute, failed: false, overload: false }], s, T + 5 * oneMinute)).toEqual({});
  expect(reviewFailureStreaks(rows.slice(0, 3), s, T)).toEqual({});
  expect(reviewFailureStreaks(rows, undefined, T)).toEqual({});
});

test('a gemini-acp PR goes to claude-acp while gemini-acp is out', () => {
  const failing = { 'gemini-acp': '3 failed runs in a row (last 2026-12-02T06:28:26.724Z) — out 60 min' };
  const d = decideReviewer({ pr: 46007, policy, signals: { ...ok, failing } });
  expect([d.reviewer, d.blocked['gemini-acp']]).toEqual(['claude-acp', '3 failed runs in a row (last 2026-12-02T06:28:26.724Z) — out 60 min']);
  expect(decideReviewer({ pr: 46007, policy, signals: ok }).reviewer).toBe('gemini-acp');
});

// REVIEW-REFUSAL-NOT-REVIEWER — 12-06 16:2x: terra's three «failures» were PR refusals (delta-base-invalid ×2 · waiver-needed).
test('refused rows never enter the streak — neither a failure nor a success', () => {
  const s = { runs: 3, blockMin: 60 };
  const refused = [0, 1, 2].map((i) => ({ reviewer: 'terra', at: T + i * oneMinute, failed: true, overload: false, refused: true }));
  expect(reviewFailureStreaks(refused, s, T + 5 * oneMinute)).toEqual({});
  const mixed = [{ reviewer: 'terra', at: T - 3 * oneMinute, failed: true, overload: false }, { reviewer: 'terra', at: T - 2 * oneMinute, failed: true, overload: false },
    ...refused, { reviewer: 'terra', at: T + 3 * oneMinute, failed: true, overload: false }];
  expect(reviewFailureStreaks(mixed, s, T + 5 * oneMinute)).toEqual({ terra: '3 failed runs in a row (last 2026-12-02T06:31:26.724Z) — out 60 min' });
});

test('three refusal ledger rows followed by gpt-6.1-terra success leave zero terra blocking', () => {
  const root = mkdtempSync(resolve(tmpdir(), 'review-mix-streak-'));
  try {
    const store = fileReviewLedgerStore(root);
    const io = { store, policy: loadReviewStagePolicy().policy! };
    const head = 'a'.repeat(40);
    const at = Date.parse('2026-12-07T04:00:00.000Z');
    for (const [i, refusal] of ['delta-diff-over-budget', 'main-merge-unknown', 'waiver-needed'].entries()) {
      const pr = 48001 + i;
      const now = new Date(at + i * 60_000);
      expect(requestReview(io, { pr, head, actor: 'REVIEW-LOOP', via: 'review-loop' }, now).ok).toBe(true);
      expect(recordReviewResult(io, { pr, head, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra', reviewed: false, verdict: null, failed: true, refused: refusal, failureReason: refusal }, now).ok).toBe(true);
    }
    const successAt = new Date(at + 3 * 60_000);
    expect(requestReview(io, { pr: 48004, head, actor: 'REVIEW-LOOP', via: 'review-loop' }, successAt).ok).toBe(true);
    expect(recordReviewResult(io, { pr: 48004, head, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'gpt-6.1-terra', reviewed: true, verdict: 'PASS' }, successAt).ok).toBe(true);
    const results = store.read().rows.filter(row => row.phase === 'result');
    expect(results.map(row => row.meta?.failed)).toEqual([false, false, false, false]);
    const pure = results.map(row => ({ reviewer: String(row.meta?.reviewer), at: Date.parse(row.at), failed: row.meta?.failed === true, overload: false, refused: typeof row.meta?.refused === 'string' }));
    expect(reviewFailureStreaks(pure, { runs: 3, blockMin: 60 }, at + 4 * 60_000)).toEqual({});
    expect(liveReviewFailureBlocks(root, policy, at + 4 * 60_000)).toEqual({});
    expect(reviewFailureStreaks([...pure.slice(0, 3).map(row => ({ ...row, failed: true, refused: false })), pure[3]!], { runs: 3, blockMin: 60 }, at + 4 * 60_000)).toEqual({});
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('subscription phase: both mix halves out → agy (gemini-acp) before grok (roles.yaml review fallback)', () => {
  const roles = parse(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/llm/roles.yaml'), 'utf8')) as { tiers: { review: { subscription: { mix: Record<string, number>; fallback: string[] } } } };
  // REVIEW-ROOM-ALL-REVIEWERS: agy (gemini-acp) is a weighted half now — still ahead of grok (grok = the only fallback)
  expect(roles.tiers.review.subscription.mix).toEqual({ terra: 40, 'claude-acp': 30, 'gemini-acp': 30 });
  expect(roles.tiers.review.subscription.fallback).toEqual(['grok']);
  // the shipped subscription row itself (mix ⊕ fallback) — not a hand-built older policy
  const shipped = roles.tiers.review.subscription;
  const sub: typeof policy = { ...policy, mix: shipped.mix as typeof policy.mix, whenBlocked: shipped.fallback as unknown as typeof policy.whenBlocked };
  const failing = { terra: 'x', 'claude-acp': 'y' };
  expect(decideReviewer({ pr: 46007, policy: sub, signals: { ...ok, failing } }).reviewer).toBe('gemini-acp');
  expect(decideReviewer({ pr: 46007, policy: sub, signals: { ...ok, failing, geminiBlocked: 'z' } }).reviewer).toBe('grok');
  expect(decideReviewer({ pr: 46007, policy: sub, signals: { ...ok, failing, geminiBlocked: 'z', grokUsable: false } }).reviewer).toBeNull();
  // sticky: a PR whose own half can run keeps it while the other halves are out, and never goes to the fallback (grok)
  const own = decideReviewer({ pr: 46007, policy: sub, signals: ok }).reviewer!;
  expect(Object.keys(shipped.mix)).toContain(own);
  const others = Object.fromEntries(Object.keys(shipped.mix).filter(r => r !== own && r !== 'gemini-acp').map(r => [r, 'x']));
  expect(decideReviewer({ pr: 46007, policy: sub, signals: { ...ok, failing: others } }).reviewer).toBe(own);
});
