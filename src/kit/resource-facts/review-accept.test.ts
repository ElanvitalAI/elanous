// REVIEW-ACCEPT-ACP (12-01 12:0x · #41265 @3c63999 · #41260 @283834d): a Claude ACP review PASS on a security-4 head stayed
// «review-required · terra none» in the land graph — its record says respondedModel "opus[1m]" (a bare alias) and
// model "acp:claude/opus", and only the alias was judged. Expectations are independent literals.
import { expect, test } from 'bun:test';
import { acceptReviewModel, acceptReviewRecord, resolveFacts, reviewMixFacts } from './facts.js';

const policy = resolveFacts({ actors: null, policy: null }).review;
const mix = reviewMixFacts({ reviewers: { terra: { engine: 'terra' }, 'claude-acp': { engine: 'claude-acp', acp_backend: 'claude' },
  'gemini-acp': { engine: 'gemini-acp', acp_backend: 'agy' }, grok: { engine: 'grok' } }, forbid: ['glm', 'zai', 'z-ai', 'zhipu'] });

test('the review mix view names the ACP backends of its reviewers and the forbid list', () => {
  expect(mix.acpBackends).toEqual(['claude', 'agy']);
  expect(mix.forbid).toEqual(['glm', 'zai', 'z-ai', 'zhipu']);
});

test('an alias respondedModel is judged by the requested ACP route: opus[1m] + acp:claude/opus is a review', () => {
  expect(acceptReviewModel('opus[1m]', policy, mix).ok).toBe(false);
  expect(acceptReviewRecord({ respondedModel: 'opus[1m]', model: 'acp:claude/opus' }, policy, mix)).toMatchObject({ ok: true, model: 'acp:claude/opus' });
});

test('a gemini ACP review over agy counts (the mix reviewer gemini-acp)', () => {
  expect(acceptReviewModel('acp:agy/gemini-4-neon-high', policy, mix)).toMatchObject({ ok: true, role: 'primary' });
  expect(acceptReviewRecord({ respondedModel: 'gemini-4-neon-high', model: 'acp:agy/gemini-4-neon-high' }, policy, mix).ok).toBe(true);
});

test('an ACP backend the mix does not run is not a review', () => {
  expect(acceptReviewModel('acp:other/some-model', policy, reviewMixFacts({ reviewers: {}, forbid: [] })).ok).toBe(false);
});

test('GLM is refused in either field — forbidden first', () => {
  expect(acceptReviewModel('acp:claude/glm-x', policy, mix).ok).toBe(false);
  expect(acceptReviewRecord({ respondedModel: 'z-ai/glm-x', model: 'acp:claude/opus' }, policy, mix).ok).toBe(false);
  expect(acceptReviewRecord({ respondedModel: 'opus[1m]', model: 'openrouter/glm-x' }, policy, mix).ok).toBe(false);
});

test('an unknown alias alone is not a review; nothing recorded is not a review', () => {
  expect(acceptReviewRecord({ respondedModel: 'mystery[1m]' }, policy, mix).ok).toBe(false);
  expect(acceptReviewRecord({}, policy, mix).ok).toBe(false);
});

test('the shipped pack: graphs/policies/llm/uses.yaml review reviewers run over claude and agy', () => {
  const live = reviewMixFacts();
  expect(live.acpBackends).toContain('claude');
  expect(live.acpBackends).toContain('agy');
  expect(live.forbid).toContain('glm');
});
