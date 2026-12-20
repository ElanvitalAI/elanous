// LAND-CAPACITY-AUTOSCALE ⑤ — a reviewer on a failure streak leaves the mix for a while (uses.yaml review.blocked.failure_streak).
// Literal expectations (OPS-RULES 11) — the 12-02 gemini-acp rows (failed=failed · overload false), not built from the product.
import { loadIncidentPolicy, readIncidents } from '../incident/index.js';
import { afterAll, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { parse } from 'yaml';
import { composeReviewMix, readLlmPackRaw } from '../resource-facts/llm-pack.js';
import { adaptiveReviewPolicy, parseReviewMixPolicy, decideReviewer, loadReviewMixPolicy, reviewFailureStreaks, type ReviewSignals } from './index.js';
import { liveReviewFailureBlocks } from './live.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, recordReviewResult, requestReview } from '../stage-ledger/review.js';
import { pinFixedReviewColumn } from './fixed-column.fixture.js';
// MAIN-RED-INDEX-RESOURCE-AND-GROK-CAP: the grok cap is one shipped value (graphs/policies/llm/accounts.yaml providers.grok.weekly_cap_percent
// · OPS-VALUE-DIVERGENT-COPIES 12-18 merged the old review copy 70 into it) — read here, never copied as a literal.
const SHIPPED_GROK_CAP = (parse(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/llm/accounts.yaml'), 'utf8')) as { providers: { grok: { weekly_cap_percent: number } } }).providers.grok.weekly_cap_percent;
// REVIEW-SUPPLY-ADAPTIVE: these scenes test the decision logic over the fixed 12-13 column (kit/review-mix/fixed-column.fixture).
const restoreFixedReviewColumn = pinFixedReviewColumn();
afterAll(restoreFixedReviewColumn);

// CLAUDE-OFF-PAID-CREDITS (대표 12-13 14:0x): the shipped no-subscription column is agy alone now (claude-acp 0) — this file tests the
// decision logic over the two-ACP pair, so it pins that pair here instead of reading it from the shipped pack.
const policy = { ...loadReviewMixPolicy(), mix: { terra: 0, 'claude-acp': 50, 'gemini-acp': 50 } };
const ok: ReviewSignals = { codexLevel: 'L0', grokUsable: true, weeklyUsableAt: () => true, geminiBlocked: null, claude: { account: 'a', home: '/h/a', looked: [], unmeasured: false } };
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
  expect(reviewFailureStreaks(rows, s, T + 5 * oneMinute)).toEqual({ 'gemini-acp': 'failure-streak blocked until 07:28Z · last reasons: unrecorded · 3 failed runs in a row (last 2026-12-02T06:28:26.724Z) — out 60 min' });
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
  expect(reviewFailureStreaks(mixed, s, T + 5 * oneMinute)).toEqual({ terra: 'failure-streak blocked until 07:31Z · last reasons: unrecorded · 3 failed runs in a row (last 2026-12-02T06:31:26.724Z) — out 60 min' });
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

test('subscription phase (CLAUDE-OFF-PAID-CREDITS 12-13 · CEO 14:0x): terra 50 : agy 50 by PR number · claude-acp 0 · one out → the other · both out → grok', () => {
  const roles = parse(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/llm/roles.yaml'), 'utf8')) as { tiers: { review: { subscription: { mix: Record<string, number>; fallback: string[] } } } };
  // CEO 12-13 14:0x «ACP claude 리뷰는 쓰지 않도록 · agy · codex 로» → agy (gemini-acp · neon) is terra's pair · grok last (70 % cap)
  // REVIEW-SUPPLY-ADAPTIVE (대표 12-17): the shipped row is the allowed set ⊕ base (the split is adaptive · supply.sim.test.ts) — this test
  // keeps the 12-13 terra : agy pair's decision logic on that fixed column.
  expect(roles.tiers.review.subscription.mix).toEqual({ terra: 25, 'claude-acp': 25, 'gemini-acp': 25, 'agy-claude': 25 });   // REVIEW-MIX-DROP-GROK 12-18 지시
  expect(roles.tiers.review.subscription.fallback).toEqual([]);
  const shipped = { mix: { terra: 50, 'gemini-acp': 50 }, fallback: ['grok'] };
  const sub: typeof policy = { ...policy, mix: shipped.mix as typeof policy.mix, whenBlocked: shipped.fallback as unknown as typeof policy.whenBlocked };
  // even PR → terra · odd PR → gemini-acp (sticky: the head is never an input) · the fingerprint names the pair's weights · never claude-acp
  expect(decideReviewer({ pr: 46006, policy: sub, signals: ok }).reviewer).toBe('terra');
  const odd = decideReviewer({ pr: 46007, policy: sub, signals: ok });
  expect([odd.primary, odd.reviewer]).toEqual(['gemini-acp', 'gemini-acp']);
  expect(odd.fingerprint).toContain('mix=terra:50/claude-acp:0/gemini-acp:50');
  // one out → the other (agy out → terra · codex at its block level → gemini-acp)
  expect(decideReviewer({ pr: 46007, policy: sub, signals: { ...ok, geminiBlocked: 'agy weekly 100 %' } }).reviewer).toBe('terra');
  expect(decideReviewer({ pr: 46006, policy: sub, signals: { ...ok, failing: { terra: 'x' } } }).reviewer).toBe('gemini-acp');
  // both out → grok under its cap · grok over it → none (waiver path) · claude-acp is never reached
  for (const pr of [46006, 46007]) {
    expect(decideReviewer({ pr, policy: sub, signals: { ...ok, failing: { terra: 'x' }, geminiBlocked: 'agy weekly 100 %' } }).reviewer).toBe('grok');
    expect(decideReviewer({ pr, policy: sub, signals: { ...ok, failing: { terra: 'x' }, geminiBlocked: 'agy weekly 100 %', grokUsable: false, weeklyUsableAt: () => false } }).reviewer).toBeNull();
  }
});

test('REVIEW-MIX-GROK-WHEN-BOTH-BLOCKED: grok weight is optional · the review cap parses · a three-reviewer fingerprint is unchanged', () => {
  expect(policy.grokCapPercent).toBe(SHIPPED_GROK_CAP);
  const three = { ...policy, mix: { terra: 40, 'claude-acp': 30, 'gemini-acp': 30 } };
  expect(decideReviewer({ pr: 46006, policy: three, signals: ok }).fingerprint).toBe('reviewer=claude-acp · primary=claude-acp · mix=terra:40/claude-acp:30/gemini-acp:30 · slot=6/10 · pr=46006 · account=a');
});

test('a single missing Claude review executable blocks its lane by name until the next probe', () => {
  const mix = { ...policy, mix: { terra: 0, 'claude-acp': 1, 'gemini-acp': 1 } };
  const rows = [{ reviewer: 'claude-acp', at: T, failed: true, overload: false,
    reason: 'failed: reviewer-bin-missing: ACP binary not found' }];
  const failing = reviewFailureStreaks(rows, { runs: 3, blockMin: 60 }, T);
  expect(failing).toEqual({ 'claude-acp': 'reviewer-bin-missing' });
  const decision = decideReviewer({ pr: 46006, policy: mix, signals: { ...ok, failing } });
  expect([decision.primary, decision.reviewer, decision.blocked['claude-acp']])
    .toEqual(['claude-acp', 'gemini-acp', 'reviewer-bin-missing']);
  expect(reviewFailureStreaks(rows, { runs: 3, blockMin: 60 }, T + 61 * oneMinute)).toEqual({});
  const recovered = [...rows, { reviewer: 'claude-acp', at: T + oneMinute, failed: false, overload: false, reason: 'pass' }];
  expect(reviewFailureStreaks(recovered, { runs: 3, blockMin: 60 }, T + oneMinute)).toEqual({});
});

test('blocked Claude and both agy groups leave a stable subscription pair even with unequal headroom', () => {
  const pack = readLlmPackRaw(resolve(import.meta.dir, '../../../graphs/policies/llm')).raw!;
  // REVIEW-MIX-DROP-GROK (12-18 지시): grok left the shipped review set — this scene tests the pair logic, so it puts grok back in a copy.
  const sub = (pack.roles as { tiers: Record<string, Record<string, { order: string[]; mix?: Record<string, number> }>> }).tiers.review!.subscription!;
  sub.order = [...sub.order, 'grok']; sub.mix = { terra: 20, 'claude-acp': 20, 'gemini-acp': 20, 'agy-claude': 20, grok: 20 };
  const adaptive = (pack.uses as { uses: { review: { adaptive: { supply: Record<string, unknown>; equal_pair?: string[] } } } }).uses.review.adaptive;
  adaptive.supply.grok = { pace: 'grok', cap_percent: 70 }; adaptive.equal_pair = ['terra', 'grok'];   // 출처: #47894 graphs/policies/llm/review-adaptive.yaml 의 12-18 이전 grok 행(git history · #47894) · 이 장면 사본에만
  const shipped = parseReviewMixPolicy(composeReviewMix(pack, 'subscription'));
  function route(pr: number, used: number | null, terraOut = false, authorFamilies: string[] = []) {
    const signals: ReviewSignals = { ...ok, claude: { account: null, home: null, looked: [], unmeasured: true },
      geminiBlocked: 'agy exhausted', weeklyUsableAt: cap => used !== null && used < cap,
      failing: terraOut ? { terra: 'failure streak' } : {} };
    const adapted = adaptiveReviewPolicy({ policy: shipped, signals, now: T, claudeAccounts: [], stopAt: 0.8, paceRows: [
      { id: 'openai-codex:default', usedPercent: 10, capPercent: 100, endMs: null }, // 출처: #47055 review-mix/supply.sim.test.ts rich codex fixture
      { id: 'grok:default', usedPercent: used, capPercent: 80, endMs: null }, // 출처: #47055 graphs/policies/llm/accounts.yaml grok weekly cap
    ] });
    return decideReviewer({ pr, policy: adapted.policy, signals, authorFamilies });
  }
  expect(route(46006, 69).mix).toEqual({ terra: 50, 'claude-acp': 0, 'gemini-acp': 0, grok: 50 });
  expect(route(46006, 69).reviewer).toBe('terra');
  expect(route(46007, 69).reviewer).toBe('grok');
  expect(route(46006, 69, true).reviewer).toBe('grok');
  for (const used of [70, 71, null]) {
    expect(route(46007, used).reviewer).toBe('terra');
    expect(route(46007, used, true).reviewer).toBeNull();
  }
  expect(route(46006, 69, false, ['codex']).reviewer).toBe('grok');
  expect(route(46007, 69, false, ['grok']).reviewer).toBe('terra');
});

test.each([
  ['no-verdict-line', 'login'],
  ['placement-none', 'placement'],
  ['idle-timeout', 'placement'],
  ['placement-none: quota exhausted', 'quota'],
])('five silent results (%s) redirect the next PR and report %s once', (failureReason, cause) => {
  const root = mkdtempSync(resolve(tmpdir(), 'review-silent-'));
  try {
    const io = { store: fileReviewLedgerStore(root), policy: loadReviewStagePolicy().policy! };
    const mix = { ...policy, failureStreak: { runs: 5, blockMin: 60 } };
    for (const [i, pr] of [46001, 46002, 46003, 46004, 46005].entries()) {
      const at = new Date(T + i * 2 * oneMinute);
      const request = { pr, head: 'a'.repeat(40), actor: 'REVIEW-LOOP', via: 'review-loop' } as const;
      expect(requestReview(io, request, at).ok).toBe(true);
      expect(recordReviewResult(io, { ...request, reviewer: 'claude-acp', reviewed: false, verdict: null, failureReason }, at).ok).toBe(true);
      if (i === 3) expect(liveReviewFailureBlocks(root, mix, at.getTime())).toEqual({});
    }
    for (const minute of [10, 67]) {
      const failing = liveReviewFailureBlocks(root, mix, T + minute * oneMinute);
      const d = decideReviewer({ pr: 46006, policy: mix, signals: { ...ok, failing } });
      expect([d.primary, d.reviewer]).toEqual(['claude-acp', 'gemini-acp']);
      expect(d.line).toContain(`claude-acp blocked: failure-streak blocked until 07:36Z · cause: ${cause}`);
    }
    const incidents = readIncidents({ stateRoot: root, policy: loadIncidentPolicy().policy! });
    expect(incidents.map(i => [i.key, i.owner, i.meta.count, i.meta.detail])).toEqual([
      ['review-supply:claude-acp', 'GUARDIAN', 1, `claude-acp out of review mix · cause: ${cause}`],
    ]);
    expect(liveReviewFailureBlocks(root, mix, T + 68 * oneMinute)).toEqual({});
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('one PR with delta failures across reviewers creates no supply incident', () => {
  const root = mkdtempSync(resolve(tmpdir(), 'review-pr-delta-'));
  try {
    const io = { store: fileReviewLedgerStore(root), policy: loadReviewStagePolicy().policy! };
    const request = { pr: 45483, head: 'b'.repeat(40), actor: 'REVIEW-LOOP', via: 'review-loop' } as const;
    for (const reviewer of ['claude-acp', 'gemini-acp']) {
      for (const failureReason of ['delta-assessment-invalid', 'delta-assessment-incomplete', 'no-verdict-line']) {
        expect(requestReview(io, request, new Date(T)).ok).toBe(true);
        expect(recordReviewResult(io, { ...request, reviewer, reviewed: false, verdict: null, failureReason }, new Date(T)).ok).toBe(true);
      }
    }
    expect(liveReviewFailureBlocks(root, policy, T)).toEqual({});
    expect(readIncidents({ stateRoot: root, policy: loadIncidentPolicy().policy! })).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
