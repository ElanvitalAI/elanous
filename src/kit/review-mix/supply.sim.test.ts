import { liveClaudeAccounts } from './claude-fuel.js';
import { loadClaudeHandsPolicy } from '../claude-hands/index.js';
import { pickClaudeAccount } from './index.js';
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
    // LLM-CURVE-BYPASS-PATHS: the usage curve scales each member's pace (mix.yaml usage_curve) — openai-codex at 90 % → ×0.1,
    // grok at 65 % → ×0.6 — so grok (5 % left, ×0.6) now outweighs terra (10 % left, ×0.1) over the same 100 h.
    expect(s.mix.grok ?? 0).toBeGreaterThan(s.mix.terra ?? 0); // 출처: #48309 usage_curve (codex 90 % ×0.1 · grok 65 % ×0.6)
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
  test('the shipped policy: adaptive on · the allowed set = terra · ACP pair · agy-claude (grok out 12-18 지시) · GLM refused anywhere', () => {
    const p = loadReviewMixPolicy();
    expect(p.adaptive).toBeDefined();
    // either phase column: the ACP pair ⊕ agy-claude always · terra only with a codex subscription · grok never (REVIEW-MIX-DROP-GROK 12-18 지시)
    expect(Object.entries(p.mix).filter(([, w]) => (w ?? 0) > 0).map(([r]) => r)).toEqual(expect.arrayContaining(['claude-acp', 'gemini-acp', 'agy-claude']));
    expect(p.mix.grok ?? 0).toBe(0);
    expect(p.whenBlocked).toEqual([]);
    expect(Object.keys(p.mix).some((r) => /glm/i.test(r))).toBe(false);
    const doc = { version: 1, review_mix: { terra: 50, glm: 50 }, forbid: ['glm'] };
    expect(() => parseReviewMixPolicy(doc)).toThrow(/forbidden/);
  });
  test('adaptiveReviewPolicy (the one door): blocked by signal → 0 · Claude pool from the signals\' verdicts', () => {
    const policy = loadReviewMixPolicy();
    const acct = (account: string, used: number): ClaudeAccountState => ({ account, home: `/h/.claude-${account}`, loggedIn: true, resetHint: null,
      sample: { account, at: NOW, status: 'allowed', overage: false, windows: { seven_day: { used, resetsAt: NOW + 100 * H, status: 'allowed' } } } });
    const signals: ReviewSignals = { codexLevel: 'L3', grokUsable: true, weeklyUsableAt: () => true, geminiBlocked: null,
      claude: { account: 'default', home: '/h/.claude', unmeasured: false, looked: [{ account: 'default', resetAt: null, resetFrom: 'sample', verdict: 'ok — chosen' }] } };
    const out = adaptiveReviewPolicy({ policy, signals, claudeAccounts: [acct('default', 0.3)], stopAt: 0.8, paceRows: rich, now: NOW });
    expect(out.policy.mix.terra).toBe(0); // codex L3 ≥ blocked.terra
    expect(out.policy.mix['claude-acp']).toBeGreaterThan(0); // 출처: #47055 review.yaml adaptive / scene value
    expect(sum(out.policy.mix)).toBe(100);
  });
});

// REVIEW-AGY-CLAUDE (대표 12-17 02:2x «agy 안에서도 neon 과 claude 둘 다»): five reviewers · agy neon out → agy-claude still reviews.
describe('REVIEW-AGY-CLAUDE · five reviewers', () => {
  const config5: AdaptiveConfig = { ...config, supply: { ...config.supply, 'agy-claude': { pace: 'agy:Claude and GPT models' } } };
  const base5 = { terra: 20, 'claude-acp': 20, 'gemini-acp': 20, 'agy-claude': 20, grok: 20 };
  const split5 = (rows: PaceFact[], pool: ReturnType<typeof claude>[], blocked = {}) => adaptiveReviewMix({ base: base5, policy: config5, now: NOW,
    supply: reviewSupplyFrom({ config: config5, reviewers: ['terra', 'claude-acp', 'gemini-acp', 'agy-claude', 'grok'], paceRows: rows, claude: { pool, stopAt: 0.8 }, blocked, now: NOW }) });
  const rich5 = [...rich, pace('agy:Claude and GPT models', 10, 95, 80)];
  test('rich: all five share · sum 100', () => {
    const s = split5(rich5, [claude('default', 0.2, 150)]);
    expect(sum(s.mix)).toBe(100);
    for (const r of ['terra', 'claude-acp', 'gemini-acp', 'agy-claude', 'grok'] as const) expect(s.mix[r] ?? 0).toBeGreaterThan(0); // 출처: #47055 review.yaml adaptive / scene value
  });
  test('agy neon blocked → agy-claude (same login, its Claude group) absorbs · and the reverse', () => {
    const neonOut = split5(rich5, [claude('default', 0.2, 150)], { 'gemini-acp': 'agy gemini weekly 100 %' });
    expect(neonOut.mix['gemini-acp']).toBe(0);
    expect(neonOut.mix['agy-claude'] ?? 0).toBeGreaterThan(0); // 출처: #47055 review.yaml adaptive / scene value
    const claudeGroupOut = split5([...rich, pace('agy:Claude and GPT models', 95, 95, 80)], [claude('default', 0.2, 150)]);
    expect(claudeGroupOut.mix['agy-claude'] ?? 0).toBe(0);
    expect(claudeGroupOut.mix['gemini-acp']).toBeGreaterThan(0); // 출처: #47055 review.yaml adaptive / scene value
  });
  test('all five blocked → no reviewer (the review waits) · GLM never a member', () => {
    const s = split5([pace('openai-codex:default', 100, 100, 10), pace('agy:Gemini Models', 95, 95, 10), pace('agy:Claude and GPT models', 95, 95, 10), pace('grok:default', 75, 80, 10)],
      [claude('default', 1, 10, 'window rejected — skipped')]);
    expect(sum(s.mix)).toBe(0);
    expect(Object.keys(s.mix).some((k) => /glm/i.test(k))).toBe(false);
  });
  test('the shipped review row runs agy-claude over agy acp on the catalog Claude model · independence family = claude', () => {
    const p = loadReviewMixPolicy();
    expect(p.reviewers['agy-claude']).toMatchObject({ acpBackend: 'agy', channels: ['acp'] });
    expect(p.independence?.reviewerFamily['agy-claude']).toBe('claude');
    expect(p.adaptive?.supply['agy-claude']).toEqual({ pace: 'agy:Claude and GPT models' });
  });
});

// #47076 r1/r1b m1 (OP 결정 12-17): an optional reviewer at weight 0 is left out of the output in every mode — reasons in diagnostics.
describe('REVIEW-AGY-CLAUDE · old fixed column stays byte-identical', () => {
  const fixed = { ...loadReviewMixPolicy(), adaptive: undefined, mix: { terra: 50, 'claude-acp': 0, 'gemini-acp': 50 }, whenBlocked: ['grok'] as const };
  const sig: ReviewSignals = { codexLevel: 'L0', grokUsable: true, weeklyUsableAt: () => true, geminiBlocked: null, claude: { account: 'default', home: '/h/.claude', looked: [], unmeasured: false } };
  test('independence (author claude) · a failure streak on agy-claude → no agy-claude line', () => {
    const ind = decideReviewer({ pr: 47301, policy: fixed, signals: sig, authorFamilies: ['claude'] });
    expect(ind.line).not.toContain('agy-claude');
    expect(Object.keys(ind.blocked)).not.toContain('agy-claude');
    const streak = decideReviewer({ pr: 47301, policy: fixed, signals: { ...sig, failing: { 'agy-claude': 'failure-streak blocked' } } });
    expect(streak.line).not.toContain('agy-claude');
    expect(streak.fingerprint).not.toContain('agy-claude');
  });
  test('adaptive split, same rule: agy-claude at weight 0 → no line, the reason in diagnostics · fingerprints identical across modes', () => {
    const adaptive = { ...loadReviewMixPolicy(), mix: { terra: 50, 'claude-acp': 0, 'gemini-acp': 50 }, whenBlocked: [] as const };
    for (const p of [fixed, adaptive]) for (const extra of [{}, { authorFamilies: ['claude'] }]) {
      const d = decideReviewer({ pr: 47301, policy: p, signals: sig, ...extra });
      expect(d.line).not.toContain('agy-claude');
      expect(Object.keys(d.blocked)).not.toContain('agy-claude');
      expect(d.fingerprint).not.toContain('agy-claude');
    }
    const d = decideReviewer({ pr: 47301, policy: adaptive, signals: sig, authorFamilies: ['claude'] });
    expect(d.diagnostics?.['agy-claude']).toContain('independence');
    // an explicit 0 weight and an absent key give the same fingerprint (old output byte-identical)
    const zero = decideReviewer({ pr: 47301, policy: { ...fixed, mix: { ...fixed.mix, 'agy-claude': 0 } }, signals: sig });
    expect(zero.fingerprint).toBe(decideReviewer({ pr: 47301, policy: fixed, signals: sig }).fingerprint);
    expect(zero.line).toBe(decideReviewer({ pr: 47301, policy: fixed, signals: sig }).line);
  });
});

test('same logged-in identity across homes contributes one Claude pace', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'supply-identity-'));
  try {
    const policy = loadReviewMixPolicy();
    const hands = { ...loadClaudeHandsPolicy(), accounts: { default: { hands: false, review: true, resetHint: null }, other: { hands: false, review: true, resetHint: null } } };
    const accounts = liveClaudeAccounts({ stateRoot: root, loggedIn: () => true, identity: () => ({ email: 'same@example.test', orgId: 'org' }), door: null,
      probe: (account) => ({ account, at: NOW, overage: false, status: 'allowed', windows: { seven_day: { used: 0.3, resetsAt: NOW + 10 * H, status: 'allowed' } } }) }, policy, hands, NOW);
    const picked = pickClaudeAccount({ accounts, fuel: hands.fuel, maxAgeMin: 60, now: NOW });
    expect(picked.looked.find(x => x.account === 'other')?.verdict).toBe('same account as default');
    const signals: ReviewSignals = { codexLevel: 'L0', grokUsable: true, weeklyUsableAt: () => true, geminiBlocked: null, claude: picked };
    const supply = adaptiveReviewPolicy({ policy, signals, claudeAccounts: accounts, stopAt: 0.8, paceRows: [], now: NOW }).supply!;
    const row = supply.rows.find(x => x.member === 'claude-acp')!;
    // one account's 0.05/h × 100 × the member's base weight (the shipped column moves — REVIEW-MIX-DROP-GROK 12-18 지시 · #47894) · two homes counted = 10 × base
    expect(row.base).toBe(policy.mix['claude-acp']);
    expect(row.pace).toBe(5 * row.base);
    expect(row.accounts.find(x => x.account === "default")?.pace).toBeCloseTo(0.05);
    expect(row.accounts.find(x => x.account === 'other')?.why).toContain('same account as default');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
