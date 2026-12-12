// SIM-WORLD supervisors · REVIEW-DELTA-NESTED-PRIOR-FINDINGS (0.4.12 P0).
// A delta re-review whose previous mustFix carries «앞 지적(앞 지적(…))» wrappers and duplicates must
// number each prior claim once (normalized finding id), so a reviewer that marks every distinct claim is
// assessed and saved — not refused as delta-assessment-incomplete. Un-nested priors keep main's result.
import { assessDeltaReview, deltaReviewIntent } from '../../../agent-substrate/self-review-cli.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

const base = (mustFix: string[]) => ({
  file: 'sim-review.json',
  headCommit: 'a'.repeat(40),
  mustFix,
  reviewInputChars: 1000,
  reviewDurationMs: 1000,
  result: {},
});

async function runReviewDeltaNestedPriorFindings(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const claimA = `\`src/sim/a-${ctx.seed}.ts\` 의 입력 검증이 빠졌다`;
  const claimB = `\`src/sim/b-${ctx.seed}.ts\` 시험이 실제 경로를 부르지 않는다`;
  const nested = base([
    `앞 지적(직전 head must #1): 앞 지적(직전 head must #3): ${claimA} — 근거: r1 — 근거: r2`,
    `앞 지적(직전 head must #2): ${claimB} — 근거: r3`,
    `앞 지적(직전 head must #1): ${claimA} — 근거: r4`,
    claimB,
  ]);

  const intent = deltaReviewIntent(nested, true);
  if (intent.includes('앞 지적(직전 head must #1): 앞 지적(') || intent.includes('#3)') || intent.includes('— 근거:')) {
    return fail('intent-still-nested', intent.slice(intent.indexOf('직전 mustFix:')));
  }

  const review = {
    verdict: 'fail' as const,
    reviewed: true,
    mustFix: [],
    shouldFix: [],
    requirements: ['DELTA-FINDING 1: OPEN | still missing at line 1', 'DELTA-FINDING 2: FIXED'],
  };
  const assessed = assessDeltaReview(review, nested, true);
  if (!assessed.valid) return fail('nested-refused', assessed);
  const wantMustFix = [`앞 지적(직전 head must #1): ${claimA} — 근거: still missing at line 1`];
  if (JSON.stringify(assessed.mustFix) !== JSON.stringify(wantMustFix)) return fail('nested-mustfix-mismatch', assessed.mustFix);

  const nextRound = assessDeltaReview({ ...review, requirements: ['DELTA-FINDING 1: OPEN | again'] }, base(assessed.mustFix), true);
  if (!nextRound.valid || JSON.stringify(nextRound.mustFix) !== JSON.stringify([`앞 지적(직전 head must #1): ${claimA} — 근거: again`])) {
    return fail('carry-grew-nesting', nextRound);
  }

  const plain = base(['X 결함', 'Y 결함']);
  const plainAssessed = assessDeltaReview({ ...review, requirements: ['DELTA-FINDING 1: FIXED', 'DELTA-FINDING 2: OPEN | z'] }, plain, true);
  if (!plainAssessed.valid || JSON.stringify(plainAssessed.mustFix) !== JSON.stringify(['앞 지적(직전 head must #2): Y 결함 — 근거: z'])) {
    return fail('plain-prior-changed', plainAssessed);
  }
  const short = assessDeltaReview({ ...review, requirements: ['DELTA-FINDING 1: FIXED'] }, plain, true);
  if (short.valid || short.reason !== 'delta-assessment-incomplete') return fail('plain-incomplete-not-refused', short);

  ctx.recorder.event('review-delta-nested-prior-findings:ok', { seed: ctx.seed, mustFix: assessed.mustFix.length });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REVIEW-DELTA-NESTED-PRIOR-FINDINGS',
    title: 'Delta re-review numbers nested/duplicate prior findings once by id — assessed, not refused; plain priors unchanged',
    run: runReviewDeltaNestedPriorFindings,
  },
];
