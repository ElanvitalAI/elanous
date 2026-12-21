import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { loadClaudeHandsPolicy, reviewAccounts } from '../claude-hands/index.js';
import { liveAdaptivePolicy, reviewSupplyLedgerPath } from './live.js';
// REVIEW-SUPPLY-ADAPTIVE scenes (대표 12-17 02:2x~02:5x): the review split follows each subscription's headroom ÷ hours to reset — rich ·
// one side spent · all tight · all blocked (the review waits) · an account spent → the same provider's other account · a new login
// joins on the next reading · grok in the split under its 70 % review cap · never GLM.
import { describe, expect, test } from 'bun:test';
import { adaptiveReviewPolicy, decideReviewer, loadReviewMixPolicy, parseReviewMixPolicy, type ClaudeAccountState, type ReviewSignals } from './index.js';
import { adaptiveReviewMix, pickAccountByPace, reviewSupplyFrom } from './supply.js';
import { NOW, H, config, base, pace, claude, split, sum, rich } from '../../../test/fixtures/review-mix-supply-sim-fixtures.js';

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

test('the next placement tick records only the replacement login and counts its aliases once', () => {
  const root = mkdtempSync(join(tmpdir(), 'switch-supply-'));
  try {
    const policy = loadReviewMixPolicy();
    const hands = loadClaudeHandsPolicy();
    const [primary, alias] = reviewAccounts(hands);
    const used = 0.3;
    const hours = 10;
    let probes = 0;
    const tick = (at: number, spent: boolean) => {
      liveAdaptivePolicy(policy, root, at, {
        hands, loggedIn: () => true, door: null, failing: () => ({}), geminiBlocked: () => null,
        paceRows: () => [], codexLevel: () => 'L0', grokUsable: () => true,
        identity: () => ({ email: 'fixture@example.test', orgId: String(spent) }),
        probe: account => {
          probes++;
          const status = spent ? 'rejected' : 'allowed';
          return { account, at, status, overage: spent,
            windows: { seven_day: { used: spent ? 1 : used, resetsAt: at + hours * H, status } } };
        },
      });
      const raw = readFileSync(reviewSupplyLedgerPath(root), 'utf8');
      expect(raw).not.toContain('@');
      const entry = JSON.parse(raw.trim().split('\n').at(-1)!);
      expect(entry.at).toBe(new Date(at).toISOString());
      return entry.rows.find((r: { reviewer: string }) => r.reviewer === 'claude-acp');
    };
    expect(tick(NOW, true).pace).toBe(0);
    const row = tick(NOW + 1, false);
    expect(row.account).toBe(primary);
    expect(row.pace).toBeCloseTo((hands.fuel.stopAt - used) / hours * 100 * policy.mix['claude-acp']);
    expect(row.accounts.find((a: { account: string }) => a.account === alias)?.why).toContain(`same account as ${primary}`);
    expect(probes).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
