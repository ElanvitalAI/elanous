// SIM-WORLD supervisors · REVIEW-DELTA-UNPARSED-CARRYOVER (0.4.13 P0).
// 실측(12-12 · #45651 r7·r8 · #45701): a FAIL round whose only must was the parser placeholder «PR 리뷰 FAIL — 재작업 필요(구체 지적
// 미파싱).» was saved, the next delta round numbered it as prior must #1, the reviewer could not judge it (no claim to look at), it was
// carried unassessed and the round FAILed again with zero concrete findings — forever. 24h ledger: 40 delta FAILs carried the placeholder.
// Proof: the saved placeholder FAIL is read by the real delta-base reader (selectSavedReviewForDelta) → no prior; a delta round with
// zero concrete findings → PASS (C1 · E1); placeholder ⊕ one concrete new must → FAIL with exactly that must (E2); a concrete prior
// OPEN with evidence and a security-4 prior stay FAIL / must-judge (C2). No shadow mode — this is the live review path.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REVIEW_UNPARSED_FAIL_PLACEHOLDER, isUnparsedFailPlaceholder, parseReviewResult } from '../../../agent-substrate/pr-reviewer.js';
import { assessDeltaReview, deltaReviewIntent, selectSavedReviewForDelta } from '../../../agent-substrate/self-review-cli.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

function saveReview(root: string, pr: string, head: string, mustFix: string[], extra: Record<string, unknown> = {}): void {
  const dir = join(root, 'review-results');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `pr-${pr}-${head.slice(0, 12)}.json`), JSON.stringify({
    pr, reviewer: 'sim', verdict: 'fail', reviewed: true, mustFix, shouldFix: [],
    headCommit: head, reviewInputChars: 7820, reviewDurationMs: 8069,
    ...extra,
  }));
}

async function runReviewDeltaUnparsedCarryover(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, 'review-delta-unparsed');
  const pr = String(45000 + (ctx.seed % 900));
  const r1Head = 'd'.repeat(40);

  // r1: the reviewer said FAIL and named nothing parseable → the parser's placeholder is the only must.
  const r1 = parseReviewResult('VERDICT: FAIL\nMUST-FIX:\n- (없음)');
  if (JSON.stringify(r1.mustFix) !== JSON.stringify([REVIEW_UNPARSED_FAIL_PLACEHOLDER])) return fail('r1-placeholder-shape-changed', r1.mustFix);
  // Saved as r8 of #45651 looked: the bare placeholder ⊕ (older save) its carried form.
  saveReview(root, pr, r1Head, [...r1.mustFix, `앞 지적(직전 head must #1): ${REVIEW_UNPARSED_FAIL_PLACEHOLDER} — 근거: 직전 must #1 은 구체 지적이 없다`]);

  // U1: the real delta-base reader drops it — nothing to carry.
  const selected = selectSavedReviewForDelta(pr, undefined, root);
  if ('error' in selected) return fail('saved-review-not-selected', selected);
  const base = selected.review;
  if (base.mustFix.length !== 0 || base.unparsedDropped !== 2) return fail('placeholder-carried-as-prior', base);
  if (deltaReviewIntent(base, true).includes('구체 지적 미파싱')) return fail('placeholder-in-delta-prompt', deltaReviewIntent(base, true));

  // E1 · C1: r2 delta — zero concrete findings. The reviewer again wrote FAIL with no must (placeholder from the parser) → PASS.
  const r2 = parseReviewResult('VERDICT: FAIL\nREQUIREMENTS:\n- 직전 must 없음');
  const r2Assessed = assessDeltaReview(r2, base, true);
  if (!r2Assessed.valid) return fail('r2-refused', r2Assessed);
  if (r2Assessed.mustFix.length !== 0 || r2Assessed.unparsedCurrent !== 1) return fail('r2-not-pass', r2Assessed);

  // E2: placeholder ⊕ one concrete new must → FAIL with that one must only.
  const concrete = `\`src/sim/unparsed-${ctx.seed}.ts\`:12 — 새 분기가 null 을 역참조한다`;
  const e2 = assessDeltaReview({ ...r2, mustFix: [REVIEW_UNPARSED_FAIL_PLACEHOLDER, `[NEW-CORRECTNESS] ${concrete}`] }, base, true);
  if (!e2.valid || JSON.stringify(e2.mustFix) !== JSON.stringify([concrete])) return fail('e2-concrete-lost-or-placeholder-kept', e2);

  // C2: a concrete prior is still judged — OPEN with evidence stays a FAIL must, placeholder beside it does not add a row.
  const priorClaim = `\`src/sim/prior-${ctx.seed}.ts\` 입력 검증이 빠졌다`;
  const head2 = 'e'.repeat(40);
  const root2 = join(root, 'c2');
  saveReview(root2, pr, head2, [priorClaim, REVIEW_UNPARSED_FAIL_PLACEHOLDER]);
  const sel2 = selectSavedReviewForDelta(pr, undefined, root2);
  if ('error' in sel2 || JSON.stringify(sel2.review.mustFix) !== JSON.stringify([priorClaim])) return fail('c2-prior-list', sel2);
  const c2 = assessDeltaReview({ verdict: 'fail', reviewed: true, mustFix: [], shouldFix: [], requirements: ['DELTA-FINDING 1: OPEN | 여전히 line 3'] }, sel2.review, true);
  if (!c2.valid || c2.mustFix.length !== 1 || !c2.mustFix[0]!.includes(priorClaim)) return fail('c2-real-prior-dropped', c2);
  // C2 · security-4: an unjudged security prior is still refused (must be judged).
  const sec = assessDeltaReview({ verdict: 'pass', reviewed: true, mustFix: [], shouldFix: [], requirements: [] },
    { ...sel2.review, security: [true], partialAssessment: true }, true);
  if (sec.valid || sec.reason !== 'delta-assessment-incomplete') return fail('c2-security-unjudged-passed', sec);
  // The matcher does not swallow concrete text that merely mentions the placeholder words.
  if (isUnparsedFailPlaceholder(`${priorClaim} (PR 리뷰 FAIL — 재작업 필요(구체 지적 미파싱).)`)) return fail('matcher-too-wide', priorClaim);

  ctx.recorder.event('review-delta-unparsed-carryover:ok', { seed: ctx.seed, priorDropped: base.unparsedDropped, r2: 'pass' });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-REVIEW-DELTA-UNPARSED-CARRYOVER-PROOF',
    title: 'Delta review never carries the «구체 지적 미파싱» placeholder — r1 unparsed FAIL → r2 zero findings → PASS; concrete and security-4 priors still FAIL',
    run: runReviewDeltaUnparsedCarryover,
  },
];
