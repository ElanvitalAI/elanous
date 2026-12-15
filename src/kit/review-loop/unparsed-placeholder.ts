// REVIEW-DELTA-UNPARSED-CARRYOVER — the parse placeholder of a FAIL that named no concrete finding (moved here from
// src/agent-substrate/pr-reviewer.ts, which re-exports it, so the land's review admission can read it without loading the review door).
// REVIEW-UNKNOWN-COUNT-FAIL-CLOSED: the admission reads a FAIL whose must is only this placeholder as «finding count unknown».

/**
 * The row a FAIL verdict gets when the reviewer named no concrete finding.
 * It is a parse outcome of that round (a reviewer-tool fault), not a claim about the code — a delta round never
 * carries it forward as a prior and never counts it as a new must (it would FAIL every later round with zero findings).
 */
export const REVIEW_UNPARSED_FAIL_PLACEHOLDER = 'PR 리뷰 FAIL — 재작업 필요(구체 지적 미파싱).';
const UNPARSED_FAIL_PLACEHOLDER_ROW = /^\s*(?:(?:\[NEW-(?:CORRECTNESS|SAFETY|DATA-LOSS)\]\s*)?앞 지적\(직전 head must #\d+\):\s*)*(?:\[NEW-(?:CORRECTNESS|SAFETY|DATA-LOSS)\]\s*)?PR 리뷰 FAIL — 재작업 필요\(구체 지적 미파싱\)\.?\s*(?:— 근거:[\s\S]*)?$/u;

/** True for the placeholder row itself or a carried form of it («앞 지적(직전 head must #n): <placeholder> — 근거: …»). */
export function isUnparsedFailPlaceholder(finding: string): boolean {
  return UNPARSED_FAIL_PLACEHOLDER_ROW.test(finding);
}
