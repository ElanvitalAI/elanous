// REVIEW-GROK-SIGNAL (12-07 10:1x P0) — literal scene: Claude default hit its subscription limit (until 12-11) → review mix = terra only,
// review cap 4, 115 waiting. The fallback grok was «blocked: usage at/over cap or unmeasured» because its only signal (the usage-store
// snapshot) is no longer written on HQ, while the account facts the brain door routes on said grok default 7 % (cap 80 %).
// No shadow mode.
import { describe, expect, test } from 'bun:test';
import { grokUsableFromFacts } from './live.js';

const CAP = 80; // 출처: #43676 resource-facts defaults grokWeeklyExhaustedPercent (CEO 12-01 «grok 은 80% 이상 못씁니다»)
describe('grok review half — account facts when the usage-store says nothing', () => {
  test('12-07 10:1x row: grok default 7 % used → usable', () => {
    expect(grokUsableFromFacts([{ provider: 'grok', usedPercent: 7, status: 'ok' }, { provider: 'openai-codex', usedPercent: 99 }], CAP)).toBe(true);
  });
  test('at or over the cap · an exhausted status · no grok row · no number → not usable', () => {
    expect(grokUsableFromFacts([{ provider: 'grok', usedPercent: 80, status: 'ok' }], CAP)).toBe(false);
    expect(grokUsableFromFacts([{ provider: 'grok', usedPercent: 10, status: 'rate-limit reached' }], CAP)).toBe(false);
    expect(grokUsableFromFacts([{ provider: 'openai-codex', usedPercent: 1 }], CAP)).toBe(false);
    expect(grokUsableFromFacts([{ provider: 'grok', usedPercent: null }], CAP)).toBe(false);
    expect(grokUsableFromFacts(null, CAP)).toBe(false);
  });
});
