// LAND-REVIEWER-ONE-SOURCE — the land door takes its reviewer list from review.yaml (the mix's own row), never a literal.
// Literal expectations (OPS-RULES 11): the 12-16 #47005 result shapes, not built from the product.
import { expect, test } from 'bun:test';
import { landReviewAccept, loadLandAcceptPolicy, parseLandAcceptPolicy, reviewIdentity } from './land-accept.js';
import { loadReviewMixPolicy } from './index.js';

const shipped = loadLandAcceptPolicy();

test('the shipped rule = the mix reviewer ids ⊕ the judges · GLM forbidden', () => {
  expect([...shipped.reviewers].sort()).toEqual(['agy-claude', 'claude-acp', 'gemini-acp', 'grok', 'terra']);   // REVIEW-AGY-CLAUDE 12-17
  expect([...shipped.reviewers].sort()).toEqual(Object.keys(loadReviewMixPolicy().reviewers).sort());
  expect(shipped.judges).toEqual(['OP-waiver', 'JUD', 'JUD-B']);
  expect(shipped.forbid).toContain('glm');
});

test('#47005: a clear gemini-acp (agy neon) verdict passes the land door', () => {
  const id = reviewIdentity({ pr: 47005, reviewer: 'gemini-acp', model: 'acp:agy/gemini-4-neon-medium', verdict: 'pass' });
  expect(landReviewAccept(id, shipped)).toEqual({ ok: true, reviewer: 'gemini-acp', why: 'mix-reviewer' });
});

test('terra · claude-acp · grok(fallback) · judges keep passing', () => {
  expect(landReviewAccept({ reviewer: 'terra', model: 'gpt-6.1-terra' }, shipped)).toMatchObject({ ok: true, why: 'mix-reviewer' });
  expect(landReviewAccept({ reviewer: 'claude-acp', model: 'acp:claude/opus' }, shipped)).toMatchObject({ ok: true, why: 'mix-reviewer' });
  expect(landReviewAccept({ reviewer: 'grok(fallback)', model: 'grok-4.7' }, shipped)).toEqual({ ok: true, reviewer: 'grok', why: 'mix-reviewer' });
  expect(landReviewAccept({ reviewer: 'OP-waiver', model: '' }, shipped)).toMatchObject({ ok: true, why: 'judge' });
  expect(landReviewAccept({ reviewer: 'JUD-B', model: '' }, shipped)).toMatchObject({ ok: true, why: 'judge' });
});

test('an old result with no reviewer field passes only on a legacy model token', () => {
  expect(landReviewAccept({ reviewer: null, model: 'gpt-6.1-terra' }, shipped)).toEqual({ ok: true, reviewer: 'terra', why: 'legacy-model' });
  expect(landReviewAccept({ reviewer: null, model: '' }, shipped)).toMatchObject({ ok: false, code: 'review-reviewer-unknown' });
  expect(landReviewAccept({ reviewer: null, model: 'gemini-4-neon-medium' }, shipped)).toMatchObject({ ok: false, code: 'review-reviewer-unknown' });
});

test('r1 must-fix: a PRESENT reviewer field that is empty / null / not a string never falls back to the legacy model tokens', () => {
  for (const doc of [{ reviewer: '', model: 'gpt-6.1-terra' }, { reviewer: null, model: 'gpt-6.1-terra' }, { reviewer: 7, model: 'claude-opus' }, { reviewer: '  ', model: 'opus' }]) {
    const id = reviewIdentity(doc);
    expect(id.reviewer).toBe('');
    expect(landReviewAccept(id, shipped)).toMatchObject({ ok: false, code: 'review-reviewer-unknown' });
  }
  expect(landReviewAccept(reviewIdentity({ model: 'gpt-6.1-terra' }), shipped)).toMatchObject({ ok: true, why: 'legacy-model' });
});

test('GLM is refused even under an allowed reviewer id or a judge name', () => {
  for (const sel of [{ reviewer: 'glm', model: 'z-ai/glm-5' }, { reviewer: 'gemini-acp', model: 'openrouter/z-ai/glm-5' },
    { reviewer: 'terra', model: 'GLM-5.1' }, { reviewer: null, model: 'zhipu/glm-5' }, { reviewer: 'JUD', model: 'glm-5' }]) {
    expect(landReviewAccept(sel, shipped)).toMatchObject({ ok: false, code: 'review-reviewer-forbidden' });
  }
});

test('an unknown reviewer is refused', () => {
  expect(landReviewAccept({ reviewer: 'kimi', model: 'kimi-k2.6' }, shipped)).toMatchObject({ ok: false, code: 'review-reviewer-unknown' });
  expect(landReviewAccept({ reviewer: 'OP', model: '' }, shipped)).toMatchObject({ ok: false, code: 'review-reviewer-unknown' });
});

test('reviewIdentity reads the first object with model|reviewer (jq `..` order)', () => {
  expect(reviewIdentity({ at: 't', nested: { reviewer: 'gemini-acp', model: 'm1' }, later: { model: 'm2' } })).toEqual({ reviewer: 'gemini-acp', model: 'm1' });
  expect(reviewIdentity({ model: 'gpt-6.1-terra', findings: [{ reviewer: 'x' }] })).toEqual({ reviewer: null, model: 'gpt-6.1-terra' });
  expect(reviewIdentity([])).toEqual({ reviewer: null, model: '' });
});

test('policy without land_accept, or a judge naming GLM, does not load', () => {
  const base = { reviewers: { terra: {} } as never, forbid: ['glm'] };
  expect(() => parseLandAcceptPolicy({}, base)).toThrow('land_accept');
  expect(() => parseLandAcceptPolicy({ land_accept: { judges: ['GLM-judge'] } }, base)).toThrow('forbidden');
  expect(parseLandAcceptPolicy({ land_accept: { judges: ['OP-waiver'] } }, base)).toEqual({ reviewers: ['terra'], judges: ['OP-waiver'], legacyModels: [], forbid: ['glm'] });
});
