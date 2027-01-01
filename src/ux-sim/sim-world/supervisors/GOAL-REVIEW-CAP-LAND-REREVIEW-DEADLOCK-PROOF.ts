import { SCENE_ABSENCE_WINDOW } from '../scene-absence-window.js';
import { landRereviewHead } from '../../../agent-substrate/self-review-cli.js';
import { decideReviewCapPolicy, REVIEW_CAP_R5_LIMIT } from '../../../agent-substrate/review-cap-policy.js';
import { loadReviewHoldPolicy, reviewAdmission, type ReviewHoldFacts, type ReviewRecord } from '../../../land-graph/review-hold.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { failHistoryCase } from './REVIEW-FAIL-HISTORY-CORE-REREVIEW-PROOF.js';
import { measureReviewDoors } from './review-cap-land-door-proof.js';

export function deadlockScene(mutation = false) {
  const policy = { ...loadReviewHoldPolicy(), absenceDelegation: SCENE_ABSENCE_WINDOW };
  const head = 'b'.repeat(40), old = 'a'.repeat(40), pr = 48307;
  const now = Date.parse(policy.absenceDelegation!.grantedAt) + 3600000;
  const fail: ReviewRecord = { head: old, verdict: 'fail', reviewer: 'reviewer', at: new Date(now - 1000).toISOString(), security: 0, must: 1 };
  // An unreadable file list is classified core by the actual land policy (fail closed).
  const facts: ReviewHoldFacts = { pr, head, title: 'fix', labels: [], files: [], landHold: null,
    pregateSecurity: { status: 'LIGHT_PASS_NOT_FULL_GATE', candidates: 0 }, postLand: true, reviews: [fail], waivers: [], now,
    carries: () => ({ same: false, unmeasured: false, reason: 'changed' }), repairPush: () => false };
  const before = reviewAdmission(facts, policy);
  const rows = [{ event: 'decision', pr, head, cls: before.admit ? '' : before.cls, why: before.admit ? '' : before.why }];
  const release = mutation ? undefined : landRereviewHead(rows, String(pr), head, [old], false);
  const door = decideReviewCapPolicy({ pr: String(pr), head, previousReviewCount: REVIEW_CAP_R5_LIMIT, opAllowlisted: false, r1CoreOpen: false, landRereviewHead: release });
  const after = door.allowed ? reviewAdmission({ ...facts, reviews: [fail, { head, verdict: 'pass', reviewer: 'reviewer', at: new Date(now).toISOString(), security: 0, must: 0 }] }, policy) : before;
  return { before: !before.admit && before.cls === 'review-required' && before.why.includes('FAIL-HISTORY-CORE-REREVIEW: core fix awaiting delta verdict'), allowed: door.allowed, after: after.admit };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-CAP-LAND-REREVIEW-DEADLOCK-PROOF', title: 'Land-required head gets one review past the closed-r1 cap',
  async run(ctx) {
    const live = deadlockScene(), mutated = deadlockScene(true);
    const blockedTicks = Array.from({ length: 5 }, () => deadlockScene(true));
    ctx.recorder.event('review.cap-land-rereview', { live, mutated, blockedTicks });
    if (!blockedTicks.every(tick => tick.before && !tick.allowed && !tick.after)) return simWorldFailure(
      `E1: five ticks without the cap exception must remain review-required and blocked; expected five blocked ticks, observed ${JSON.stringify(blockedTicks)}.`,
    );
    // Unlike an unreadable file list, this core path does not have an independent gate-code hold.
    // The paired no-FAIL case distinguishes the fail-history requirement from other holds.
    const history = failHistoryCase().observed;
    if (history.c1 !== 'review-required' || !history.c1Code) return simWorldFailure(
      `A core PR with an earlier FAIL needs a fail-history review; expected review-required with its code, observed ${history.c1} with code ${history.c1Code}.`,
    );
    if (history.c1s !== 'review-required' || !history.c1sCode) return simWorldFailure(
      `A security PR with an earlier FAIL needs a fail-history review; expected review-required with its security code, observed ${history.c1s} with code ${history.c1sCode}.`,
    );
    if (history.c2 !== 'admit:clear' || history.c3 !== 'admit:carried' || history.c3head !== 'review-required') return simWorldFailure(
      `A clear review and an unchanged diff must admit, but head-scoped review must not carry; observed ${JSON.stringify({ clear: history.c2, carried: history.c3, head: history.c3head })}.`,
    );
    if (history.e2 !== 'admit:not-required') return simWorldFailure(
      `The same core PR without a FAIL must not need review; expected admit:not-required, observed ${history.e2}.`,
    );
    if (history.e1 !== 'admit:not-required') return simWorldFailure(
      `An edge-only PR with an earlier FAIL must not need a core rereview; expected admit:not-required, observed ${history.e1}.`,
    );
    if (history.e3 !== 'review-required' || !history.e3Code) return simWorldFailure(
      `Unreadable files with an earlier FAIL must require review with its fail-history code; observed ${history.e3} with code ${history.e3Code}.`,
    );
    if (history.e4 !== 'fail-closed') return simWorldFailure(
      `A policy missing the fail-history rule must fail closed; expected fail-closed, observed ${history.e4}.`,
    );
    try { await measureReviewDoors(); } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error));
    }
    const ok = live.before && live.allowed && live.after && mutated.before && !mutated.allowed && !mutated.after;
    return ok ? { ok: true } : simWorldFailure(
      `Expected only the live review to clear the cap and land hold. Observed ${JSON.stringify({ live, mutated })}`,
    );
  },
}];
