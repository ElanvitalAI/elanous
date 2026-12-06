// LAND-CAPACITY-AUTOSCALE ⑤ — a reviewer on a failure streak leaves the mix for a while (uses.yaml review.blocked.failure_streak).
// Literal expectations (OPS-RULES 11) — the 12-02 gemini-acp rows (failed=failed · overload false), not built from the product.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { decideReviewer, loadReviewMixPolicy, reviewFailureStreaks, type ReviewSignals } from './index.js';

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

test('subscription phase: both mix halves out → agy (gemini-acp) before grok (roles.yaml review fallback)', () => {
  const roles = parse(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/llm/roles.yaml'), 'utf8')) as { tiers: { review: { subscription: { mix: Record<string, number>; fallback: string[] } } } };
  expect(roles.tiers.review.subscription.fallback).toEqual(['gemini-acp', 'grok']);
  const sub = { ...policy, mix: { terra: 50, 'claude-acp': 50, 'gemini-acp': 0 }, whenBlocked: ['gemini-acp', 'grok'] as const };
  const failing = { terra: 'x', 'claude-acp': 'y' };
  expect(decideReviewer({ pr: 46007, policy: sub, signals: { ...ok, failing } }).reviewer).toBe('gemini-acp');
  expect(decideReviewer({ pr: 46007, policy: sub, signals: { ...ok, failing, geminiBlocked: 'z' } }).reviewer).toBe('grok');
  expect(decideReviewer({ pr: 46007, policy: sub, signals: { ...ok, failing, geminiBlocked: 'z', grokUsable: false } }).reviewer).toBeNull();
  // sticky: a PR whose own reviewer can run never moves to the fallback
  expect(decideReviewer({ pr: 46007, policy: sub, signals: ok }).reviewer).not.toBe('gemini-acp');
});
