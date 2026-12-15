import { loadReviewHoldPolicy, reviewAdmission, type ReviewHoldFacts } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-45765-PROOF',
  title: 'A passing review on the repaired head clears the landing review gate',
  async run(ctx) {
    const oldHead = '1111111111111111111111111111111111111111';
    const head = '2222222222222222222222222222222222222222';
    const policy = loadReviewHoldPolicy();
    const facts: ReviewHoldFacts = {
      pr: 45765, head, title: 'Repair TC supervisor regressions', labels: [], landHold: null,
      now: Date.parse('2026-12-13T02:00:00Z'),
      files: ['src/loop-agent/v3/agent-yaml.ts'], waivers: [],
      pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 1 },
      reviews: [{ head: oldHead, verdict: 'pass', reviewer: 'sim-reviewer', at: '2026-12-13T00:00:00Z' }],
      carries: () => ({ same: false, unmeasured: false, reason: 'different patch' }),
    };
    const stale = reviewAdmission(facts, policy);
    // REVIEW-UNKNOWN-COUNT-FAIL-CLOSED: the blocking FAIL carries its finding (an open core) — a FAIL with no countable finding is read
    // again (review-required) instead, which is not what this scene is about.
    const blocked = reviewAdmission({
      ...facts,
      reviews: [...facts.reviews, { head, verdict: 'fail', reviewer: 'sim-reviewer', at: '2026-12-13T01:00:00Z', must: 1,
        proof: { findings: [{ text: 'the repaired supervisor still drops its tick', class: 'core' }] } }],
    }, policy);
    const cleared = reviewAdmission({
      ...facts,
      reviews: [...facts.reviews, { head, verdict: 'pass', reviewer: 'sim-reviewer', at: '2026-12-13T01:00:00Z' }],
    }, policy);
    ctx.recorder.event('repair-review-admission', { stale, blocked, cleared });
    if (stale.admit || stale.cls !== 'review-required' || blocked.admit || blocked.cls !== 'review-fail'
      || !cleared.admit || cleared.via !== 'clear') {
      return {
        ok: false,
        reason: 'Landing review did not require a passing review of the repaired head',
        diff: JSON.stringify({ stale, blocked, cleared }),
      };
    }
    return { ok: true };
  },
}];
