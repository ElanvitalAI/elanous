// TRAIN-LANES ① DOCS-SEC4-NOT-APPLICABLE (대표 12-07 21:0x «큰 돌 때문에 작은 돌이 막히지 않도록» · LANE-TRIAGE §7) — literal 12-07
// case: #43837 changed only 내부 문서 `INQUIRY-TO-PROPOSAL`; its light pregate receipt said security=REVIEW_REQUIRED
// (heuristic candidates on added lines), so the train parked it for an hour on «security-4 review gave no verdict — waiting for a
// REVIEW-LOOP slot». A docs-only change cannot carry a security-4 defect. The scene drives the real admission
// (reviewAdmission ⊕ the shipped graphs/policies/land-review-hold.yaml) the train intake and land graph read:
//   ① #43837 shape (docs only · REVIEW_REQUIRED 3 candidates · no review) → admitted, not-required (wait 0)
//   ② the same docs change plus one security-4 path (src/auth/…) → review-required (as before)
//   ③ a docs page under a security-sounding folder (docs/auth/…) → admitted: the canonical table never counts docs as security-4
//     (judge-butler/done-when.ts isNonExecutablePath — one rule, not a second list)
//   ④ docs only but the receipt security block is unreadable → review-required (fail closed)
//   ⑤ docs only with a FAIL of unknown security count on this head → still blocked (a FAIL on file binds) — REVIEW-UNKNOWN-COUNT-FAIL-CLOSED
//     (OP 12-14 20시대 ② · shipped unknown_count_reread 0): never admitted · straight to the delegation list (review-fail)
//   ⑥ an ordinary source change with REVIEW_REQUIRED → review-required (unchanged)
// No shadow mode.
import { loadReviewHoldPolicy, reviewAdmission, type ReviewHoldFacts } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';

const H = '4e1c0a7d2b9f3e5a6c8d0b1f2a3c4e5d6f7a8b9c';
const NONE: ReviewHoldFacts['carries'] = () => ({ same: false, unmeasured: false, reason: 'PR-own diff changed' });
const facts = (over: Partial<ReviewHoldFacts>): ReviewHoldFacts => ({
  pr: 43837, head: H, title: 'docs(conductor): INQUIRY-TO-PROPOSAL', labels: [], files: ['docs/conductor/INQUIRY-TO-PROPOSAL.md'],
  landHold: null, pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 3 }, reviews: [], waivers: [], carries: NONE,
  // the scene's own day (12-07): inside the 11-03 absence delegation (OP-AUTO-WAIVER-EXPIRE has its own scene)
  now: Date.parse('2026-12-07T12:00:00Z'), ...over,
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-SEC4-NOT-APPLICABLE',
  title: 'A docs-only PR is never parked waiting for a security-4 review',
  async run() {
    const policy = loadReviewHoldPolicy();
    const got = {
      docsOnly: reviewAdmission(facts({}), policy),
      docsPlusAuth: reviewAdmission(facts({ files: ['docs/conductor/INQUIRY-TO-PROPOSAL.md', 'src/auth/session.ts'] }), policy),
      docsAuthPath: reviewAdmission(facts({ files: ['docs/auth/login-flow.md'] }), policy),
      unreadable: reviewAdmission(facts({ pregateSecurity: 'unreadable' }), policy),
      failOnHead: reviewAdmission(facts({ reviews: [{ head: H, verdict: 'fail', reviewer: 'sim-reviewer', at: '2026-12-07T11:40:00Z' }] }), policy),
      source: reviewAdmission(facts({ files: ['src/land-graph/train/body.ts'] }), policy),
    };
    const ok = got.docsOnly.admit && got.docsOnly.via === 'not-required'
      && !got.docsPlusAuth.admit && got.docsPlusAuth.cls === 'review-required'
      && got.docsAuthPath.admit && got.docsAuthPath.via === 'not-required'
      && !got.unreadable.admit && got.unreadable.cls === 'review-required'
      && !got.failOnHead.admit && got.failOnHead.cls === 'review-fail'
      && !got.source.admit && got.source.cls === 'review-required';
    const line = Object.fromEntries(Object.entries(got).map(([k, a]) => [k, a.admit ? `admit:${a.via}` : `wait:${a.cls}`]));
    return ok ? { ok: true } : { ok: false, reason: 'docs-only security-4 admission mismatch', diff: JSON.stringify(line) };
  },
}];
