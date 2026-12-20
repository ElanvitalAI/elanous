import { describe, expect, test } from 'bun:test';
import { decideReviewer, loadReviewMixPolicy, type ReviewSignals } from './index.js';
import { adaptiveReviewMix, reviewSupplyFrom, type AdaptiveConfig, type PaceFact } from './supply.js';
import { NOW, config, pace, claude, sum, rich } from '../../../test/fixtures/review-mix-supply-sim-fixtures.js';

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
