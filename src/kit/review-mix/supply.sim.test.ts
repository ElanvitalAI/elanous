// REVIEW-SUPPLY-ADAPTIVE scenes (대표 12-17 02:2x~02:5x): the review split follows each subscription's headroom ÷ hours to reset — rich ·
// one side spent · all tight · all blocked (the review waits) · an account spent → the same provider's other account · a new login
// joins on the next reading · grok in the split under its 70 % review cap · never GLM.
import { describe, expect, test } from 'bun:test';
import { adaptiveReviewPolicy, decideReviewer, loadReviewMixPolicy, parseReviewMixPolicy, type ClaudeAccountState, type ReviewSignals } from './index.js';
import { adaptiveReviewMix, pickAccountByPace, reviewSupplyFrom, type AdaptiveConfig, type PaceFact } from './supply.js';

const NOW = Date.UTC(2026, 11, 16, 17, 0);
const H = 3_600_000;
const config: AdaptiveConfig = { floorPercent: 5, ceilingPercent: 60, minHours: 1, unknownResetHours: 168, // 출처: #47055 review.yaml adaptive / scene value
  supply: { terra: { pace: 'openai-codex' }, 'claude-acp': { pool: 'claude' }, 'gemini-acp': { pace: 'agy:Gemini Models' }, grok: { pace: 'grok', capPercent: 70 } } }; // 출처: #47055 review.yaml adaptive / scene value
const base = { terra: 25, 'claude-acp': 25, 'gemini-acp': 25, grok: 25 };
const pace = (id: string, used: number, cap: number, hours: number): PaceFact => ({ id, usedPercent: used, capPercent: cap, endMs: NOW + hours * H });
const claude = (account: string, used: number, hours: number, verdict = 'ok') => ({ account, verdict, sevenDay: { used, resetsAt: NOW + hours * H } });
const split = (rows: PaceFact[], pool: ReturnType<typeof claude>[], blocked = {}) => adaptiveReviewMix({ base, policy: config, now: NOW,
  supply: reviewSupplyFrom({ config, reviewers: ['terra', 'claude-acp', 'gemini-acp', 'grok'], paceRows: rows, claude: { pool, stopAt: 0.8 }, blocked, now: NOW }) });
const sum = (m: Record<string, number | undefined>) => Object.values(m).reduce<number>((a, b) => a + (b ?? 0), 0);
const rich = [pace('openai-codex:default', 20, 100, 120), pace('openai-codex:team', 20, 100, 120), pace('agy:Gemini Models', 5, 95, 80), pace('grok:default', 20, 80, 40)];

describe('REVIEW-SUPPLY-ADAPTIVE · the split follows the supply', () => {
  test('rich: every reviewer has a share · sums to 100 · ceiling 60 holds', () => {
    const s = split(rich, [claude('default', 0.2, 150)]);
    expect(sum(s.mix)).toBe(100);
    for (const r of ['terra', 'claude-acp', 'gemini-acp', 'grok'] as const) expect(s.mix[r] ?? 0).toBeGreaterThan(0); // 출처: #47055 review.yaml adaptive / scene value
    expect(Math.max(...Object.values(s.mix).map(Number))).toBeLessThanOrEqual(60); // 출처: #47055 review.yaml adaptive / scene value
  });
  test('one side spent: claude rejected → 0 · the other three absorb it', () => {
    const before = split(rich, [claude('default', 0.2, 150)]);
    const after = split(rich, [claude('default', 1, 30, 'window rejected — skipped')]);
    expect(after.mix['claude-acp']).toBe(0);
    expect(sum(after.mix)).toBe(100);
    for (const r of ['terra', 'gemini-acp', 'grok'] as const) expect(after.mix[r]!).toBeGreaterThan(before.mix[r]!);
    expect(after.rows.find((r) => r.member === 'claude-acp')!.why).toContain('window rejected');
  });
  test('all tight: shares differ by pace — the window resetting soonest with room gets the most', () => {
    const tight = [pace('openai-codex:default', 90, 100, 100), pace('agy:Gemini Models', 85, 95, 4), pace('grok:default', 65, 80, 100)];
    const s = split(tight, [claude('default', 0.75, 100)]);
    expect(sum(s.mix)).toBe(100);
    expect(s.mix['gemini-acp']).toBe(Math.max(...Object.values(s.mix).map(Number)));
    expect(s.mix.grok ?? 0).toBeLessThanOrEqual(s.mix.terra); // grok: under its 70 % review cap only 5 % left (terra 10 %) over the same 100 h
  });
  test('three states give three different splits', () => {
    const a = split(rich, [claude('default', 0.2, 150)]).line;
    const b = split(rich, [claude('default', 1, 30, 'window rejected — skipped')]).line;
    const c = split([pace('openai-codex:default', 90, 100, 100), pace('agy:Gemini Models', 85, 95, 4), pace('grok:default', 65, 80, 100)], [claude('default', 0.75, 100)]).line;
    expect(new Set([a, b, c]).size).toBe(3);
  });
  test('all blocked: every reviewer 0 → no reviewer (the review waits · no fallback)', () => {
    const s = split([pace('openai-codex:default', 100, 100, 10), pace('agy:Gemini Models', 95, 95, 10), pace('grok:default', 75, 80, 10)], [claude('default', 1, 10, 'window rejected — skipped')]);
    expect(sum(s.mix)).toBe(0);
    const policy = { ...loadReviewMixPolicy(), mix: s.mix, whenBlocked: [] };
    const d = decideReviewer({ pr: 47100, policy, signals: null });
    expect(d.reviewer).toBeNull();
    expect(d.order).toEqual([]);
  });
  test('grok joins the split (not only a fallback) and its 70 % review cap is its stop line', () => {
    expect(split(rich, [claude('default', 0.2, 150)]).mix.grok ?? 0).toBeGreaterThan(0); // 출처: #47055 review.yaml adaptive / scene value
    expect(split([...rich.slice(0, 3), pace('grok:default', 72, 80, 40)], [claude('default', 0.2, 150)]).mix.grok ?? 0).toBe(0);
  });
  test('an account spent → the same provider\'s other account · a new login joins on the next reading', () => {
    const p = { minHours: 1, unknownResetHours: 168 }; // 출처: #47055 review.yaml adaptive / scene value
    expect(pickAccountByPace([{ account: 'team', used: 1, cap: 1, resetsAt: NOW + 5 * H, blocked: null }, { account: 'third', used: 0.3, cap: 1, resetsAt: NOW + 100 * H, blocked: null }], NOW, p).account).toBe('third'); // 출처: #47055 review.yaml adaptive / scene value
    const one = split(rich.filter((r) => r.id !== 'openai-codex:team'), [claude('default', 0.2, 150)]);
    const two = split(rich, [claude('default', 0.2, 150)]);
    expect(two.mix.terra).toBeGreaterThan(one.mix.terra); // a second codex window = more terra share
    const solo = split(rich, [claude('third', 1, 30, 'window rejected — skipped')]);
    const relogin = split(rich, [claude('third', 1, 30, 'window rejected — skipped'), claude('default', 0.25, 150)]);
    expect(solo.mix['claude-acp']).toBe(0);
    expect(relogin.mix['claude-acp']).toBeGreaterThan(0); // 출처: #47055 review.yaml adaptive / scene value
    expect(relogin.rows.find((r) => r.member === 'claude-acp')!.account).toBe('default');
  });
  test('no usage snapshot / no sample = fail-closed (0), never a guess', () => {
    const s = adaptiveReviewMix({ base, policy: config, now: NOW, supply: reviewSupplyFrom({ config, reviewers: ['terra', 'claude-acp', 'gemini-acp', 'grok'], paceRows: null,
      claude: { pool: [{ account: 'default', verdict: 'ok (no fresh sample)', sevenDay: null }], stopAt: 0.8 }, blocked: {}, now: NOW }) });
    expect(sum(s.mix)).toBe(0);
    expect(s.line).toContain('fail-closed');
  });
  test('the shipped policy: adaptive on · the allowed set has all four · GLM refused anywhere', () => {
    const p = loadReviewMixPolicy();
    expect(p.adaptive).toBeDefined();
    // either phase column: the ACP pair ⊕ grok always · terra only with a codex subscription
    expect(Object.entries(p.mix).filter(([, w]) => (w ?? 0) > 0).map(([r]) => r)).toEqual(expect.arrayContaining(['claude-acp', 'gemini-acp', 'grok']));
    expect(p.whenBlocked).toEqual([]);
    expect(Object.keys(p.mix).some((r) => /glm/i.test(r))).toBe(false);
    const doc = { version: 1, review_mix: { terra: 50, glm: 50 }, forbid: ['glm'] };
    expect(() => parseReviewMixPolicy(doc)).toThrow(/forbidden/);
  });
  test('adaptiveReviewPolicy (the one door): blocked by signal → 0 · Claude pool from the signals\' verdicts', () => {
    const policy = loadReviewMixPolicy();
    const acct = (account: string, used: number): ClaudeAccountState => ({ account, home: `/h/.claude-${account}`, loggedIn: true, resetHint: null,
      sample: { account, at: NOW, status: 'allowed', overage: false, windows: { seven_day: { used, resetsAt: NOW + 100 * H, status: 'allowed' } } } });
    const signals: ReviewSignals = { codexLevel: 'L3', grokUsable: true, geminiBlocked: null,
      claude: { account: 'default', home: '/h/.claude', unmeasured: false, looked: [{ account: 'default', resetAt: null, resetFrom: 'sample', verdict: 'ok — chosen' }] } };
    const out = adaptiveReviewPolicy({ policy, signals, claudeAccounts: [acct('default', 0.3)], stopAt: 0.8, paceRows: rich, now: NOW });
    expect(out.policy.mix.terra).toBe(0); // codex L3 ≥ blocked.terra
    expect(out.policy.mix['claude-acp']).toBeGreaterThan(0); // 출처: #47055 review.yaml adaptive / scene value
    expect(sum(out.policy.mix)).toBe(100);
  });
});
