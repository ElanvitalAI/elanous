// REVIEW-ROUTE-BY-PR-SIZE (0.4.22) — 12-20 01:xx #48332 (2.4 MB) · #48333 (260 KB): the mix gave the PR to gemini-acp (input cap
// 200 KB) and every weighted lane refused it input-too-large, while a usable reviewer with a larger cap sat out at weight 0.
// A: once the decision's lanes are all too small for the measured input, the reviewers the decision did not weight but that are not
//    blocked by any signal (its `fallback` ⊕ those out only for «weight 0») whose cap is larger take the PR, largest-fitting last
//    (smallest sufficient cap first) · a block by quota · login · independence · policy («no fallback») is never overridden ·
//    none fits → one line naming the size and the largest cap: split the PR.
import type { ReviewDecision, Reviewer } from './index.js';

/** The only «blocked» reason that is a weighting choice, not a signal: such a reviewer may take a PR the weighted ones cannot hold. */
export const SIZE_ROUTABLE_BLOCK = 'weight 0';

/** Pure: the reviewers to add after every lane refused `rejectedCap` bytes — usable, untried, cap > rejectedCap, smallest cap first. */
export function sizeFitLanes(decision: Pick<ReviewDecision, 'order' | 'fallback' | 'blocked'>, rejectedCap: number,
  capOf: (r: Reviewer) => number, tried: ReadonlySet<string>): Reviewer[] {
  const usable = new Set<Reviewer>([...decision.fallback,
    ...(Object.entries(decision.blocked) as Array<[Reviewer, string]>).filter(([, why]) => why === SIZE_ROUTABLE_BLOCK).map(([r]) => r)]);
  return [...usable].filter(r => !tried.has(r) && capOf(r) > rejectedCap).sort((a, b) => capOf(a) - capOf(b) || a.localeCompare(b));
}

/** The refusal line when no usable reviewer can hold the input (the PR must be split). */
export function splitSuggestion(inputBytes: number | null, largestCap: number): string {
  return `input-too-large for every usable reviewer · ${inputBytes ?? 'unknown'} bytes > largest cap ${largestCap} — split the PR (REVIEW-ROUTE-BY-PR-SIZE)`;
}
