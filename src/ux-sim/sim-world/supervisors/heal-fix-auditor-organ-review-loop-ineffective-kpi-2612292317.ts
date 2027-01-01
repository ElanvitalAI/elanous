// HEAL-FIX-AUDITOR-ORGAN-REVIEW-LOOP-INEFFECTIVE-KPI-2612292317 — Only the failing review hold expires while the line continues.
// This scene enters the real review-loop planner. The outside is only the wait ledger and clock.
import { planReviewTick, runKey, type ReviewLoopPolicy, type ReviewLoopState } from '../../../kit/review-loop/engine.js';
import type { ReviewWait } from '../../../kit/review-loop/waits.js';
import type { SimWorldScenario } from '../types.js';

const policy: ReviewLoopPolicy = {
  overloadStreakMax: 2,
  overloadCoolMin: 30,
  noResultMin: 15,
  retryMax: 1,
  retryExpireMin: 10,
  sameHeadRunMax: 2,
  stallMaxPerHead: 3,
  reviewWaitingMax: 0,
  trainRequestMaxAgeMin: 720,
};
const at = new Date('2026-12-29T22:00:00.000Z');
const beforeExpiry = new Date('2026-12-29T22:05:00.000Z');
const afterExpiry = new Date('2026-12-29T22:11:00.000Z');
const failing = { pr: 191, head: '191-head-ineffective-kpi' };
const unrelated = { pr: 192, head: '192-head-continues' };
const failingKey = runKey(failing.pr, failing.head);
const waits: readonly ReviewWait[] = [
  { ...failing, since: at.toISOString() },
  { ...unrelated, since: at.toISOString() },
];

function state(): ReviewLoopState {
  return {
    v: 1,
    runs: [], overload: {}, retries: {}, settled: {}, waived: [], picks: [],
    incidents: [failingKey],
    headRuns: { [failingKey]: { n: 2, at: at.toISOString() } },
    stalls: { [failingKey]: 3 },
    stallAt: { [failingKey]: at.toISOString() },
  };
}

const decide = (pr: number) => ({ reviewer: 'terra' as const, line: `#${pr} synthetic reviewer` });

const scenario: SimWorldScenario = {
  id: 'HEAL-FIX-AUDITOR-ORGAN-REVIEW-LOOP-INEFFECTIVE-KPI-2612292317',
  title: 'Only the failing review hold expires while the line continues',
  async run(ctx) {
    const heldState = state();
    const held = planReviewTick({ now: beforeExpiry, state: heldState, waits, runStates: new Map(), hasResult: () => false, free: 2, decide, policy });
    const heldTargets = held.steps.filter(step => step.action === 'review').map(step => step.target);
    const failTarget = runKey(failing.pr, failing.head);
    const unrelatedTarget = runKey(unrelated.pr, unrelated.head);
    if (heldTargets.includes(failTarget) || !heldTargets.includes(unrelatedTarget))
      return { ok: false, diff: `before expiry dispatch=${JSON.stringify(heldTargets)}` };
    if (!held.stuck?.some(row => row.target === failTarget && row.why.includes('stalled 3 times')))
      return { ok: false, diff: `stall hold missing before expiry: ${JSON.stringify(held.stuck)}` };
    if (!heldState.incidents.includes(failTarget))
      return { ok: false, diff: `failing hold/signal missing: ${JSON.stringify(held.steps)}` };

    const expiredState = state();
    const expired = planReviewTick({ now: afterExpiry, state: expiredState, waits, runStates: new Map(), hasResult: () => false, free: 2, decide, policy });
    const resumedTargets = expired.steps.filter(step => step.action === 'review').map(step => step.target);
    if (!resumedTargets.includes(failTarget) || !resumedTargets.includes(unrelatedTarget))
      return { ok: false, diff: `after expiry dispatch=${JSON.stringify(resumedTargets)}` };
    if (!expiredState.incidents.includes(failTarget) || expiredState.stalls?.[failTarget] !== 3)
      return { ok: false, diff: 'failure signal was cleared while the hold expired' };
    // REVIEW-BUDGET-STOPS-ONE-PR: a round-cap hold is not this line's hold — it does not expire with the stall budget.
    const cappedState = { ...state(), capHeld: { [failingKey]: { pr: failing.pr, head: failing.head, at: at.toISOString(), why: 'waiver-needed' } } };
    const capped = planReviewTick({ now: afterExpiry, state: cappedState, waits, runStates: new Map(), hasResult: () => false, free: 2, decide, policy });
    const cappedTargets = capped.steps.filter(step => step.action === 'review').map(step => step.target);
    if (cappedTargets.includes(failTarget) || !cappedTargets.includes(unrelatedTarget))
      return { ok: false, diff: `a capped PR came back by itself: dispatch=${JSON.stringify(cappedTargets)}` };

    ctx.recorder.event('review-loop.ineffective-kpi', {
      beforeExpiry: { held: failTarget, continued: unrelatedTarget },
      afterExpiry: { resumed: [failTarget, unrelatedTarget], signalPreserved: true },
      timeoutMinutes: 10,
    });
    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scenario,
  { ...scenario, id: 'GOAL-LAND-REPAIR-63388-PROOF' },
];
