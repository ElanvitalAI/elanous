// SIM-WORLD supervisors · REVIEW-MUSTFIX-INFLATION (0.4.13 P0 · owner REVIEW-LOOP · OP 12-12).
// S: a delta round asks the reviewer to judge every prior must (`DELTA-FINDING <n>: FIXED|OPEN`).
// C: the same finding was carried again every round — 12-11 #45340 mustFix 6 → 12 → 18 · 12-12 #45534 the same 3 → 13 — and the
//    reviewer could not judge them all → `delta-assessment-incomplete`, the 1st review refusal of the night and morning.
// A: review-inter-round.yaml `delta_prior` — one row per claim · FIXED claims dropped · security-4 first · cap · partial verdict.
// Scenes (REAL consolidateDeltaBase · REAL assessDeltaReview · the REAL policy file · LLM 0 · no network):
//   S1 three rounds, the reviewer answers every prior OPEN and re-raises the same 3 as [NEW-CORRECTNESS] → the list stays 3 each
//      round (old door, same answers: 3 → 6 → 6 → 6 — main's REVIEW-DELTA-NESTED-PRIOR-FINDINGS unwraps carried priors,
//      but the [NEW-…] re-raises still double the list; before it 3 → 6 → 9 → 12).
//   S2 partial: 3 priors, only #1 judged FIXED → a verdict (not a refusal) · the 2 unjudged carry unchanged.
//   S3 security-4 prior left unjudged → refused `delta-assessment-incomplete` naming that row.
//   S4 cap: 12 distinct priors → 8 shown, 4 carried unassessed (none lost) · a claim FIXED in an earlier round is dropped.
//   S5 revert switch: `delta_prior` absent → the old all-or-fail door.
import { readFileSync } from 'node:fs';
import { assessDeltaReview, consolidateDeltaBase, deltaPriorFindings, type SavedReviewForDelta } from '../../../agent-substrate/self-review-cli.js';
import type { ReviewResult } from '../../../agent-substrate/pr-reviewer.js';
import { REVIEW_INTER_ROUND_POLICY_FILE, loadInterRoundPolicy, parseInterRoundPolicy, type InterRoundPolicy } from '../../../kit/review-loop/inter-round.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const base = (mustFix: string[]): SavedReviewForDelta => ({ file: 'sim', headCommit: 'a'.repeat(40), mustFix, reviewInputChars: 3000, reviewDurationMs: 3000, result: {} });
const answer = (mustFix: string[], requirements: string[]): ReviewResult => ({ verdict: mustFix.length ? 'fail' : 'pass', mustFix, shouldFix: [], requirements } as unknown as ReviewResult);
const livePolicy = () => loadInterRoundPolicy();
const oldPolicy = (): InterRoundPolicy => parseInterRoundPolicy(readFileSync(REVIEW_INTER_ROUND_POLICY_FILE, 'utf8').replace(/^delta_prior:\n(?:[ \t]+.*\n)+/mu, ''));

/** The #45534 shape: three findings the reviewer keeps finding. */
export const SAME_THREE = [
  '`src/kit/review-mix/live.ts:34` treats delta-assessment-incomplete as a reviewer failure, so the streak blocks the reviewer',
  '`src/kit/review-loop/index.ts:309` retry classifier misses the `refused:` prefix of the delta refusal row',
  '`graphs/policies/review-mix.yaml` nonReviewerReasons is not read by the hold path, the PR is never held',
];

/** Rounds of «every prior OPEN ⊕ the same findings re-raised as new»; returns the must-list size after each round. */
export function replaySameFindings(rounds: number, policy: () => InterRoundPolicy): number[] {
  let prior = [...SAME_THREE];
  const sizes: number[] = [prior.length];
  for (let r = 0; r < rounds; r++) {
    const b = consolidateDeltaBase(base(prior), [], policy);
    const req = deltaPriorFindings(b).map((_, i) => `DELTA-FINDING ${i + 1}: OPEN | still at round ${r + 2}`);
    const a = assessDeltaReview(answer(SAME_THREE.map((f) => `[NEW-CORRECTNESS] ${f}`), req), b, true);
    if (!a.valid) throw new Error(`delta refused: ${a.reason}`);
    prior = a.mustFix;
    sizes.push(prior.length);
  }
  return sizes;
}

async function sameFindingsStayFlat(): Promise<SimWorldScenarioOutcome> {
  const after = replaySameFindings(3, livePolicy);
  if (after.some((n) => n > SAME_THREE.length)) return fail('S1-list-grew', after);
  const before = replaySameFindings(3, oldPolicy);
  if (before[before.length - 1]! <= SAME_THREE.length) return fail('S1-old-door-not-reproduced', before);
  return { ok: true };
}

async function partialIsVerdict(): Promise<SimWorldScenarioOutcome> {
  const b = consolidateDeltaBase(base([...SAME_THREE]), [], livePolicy);
  const a = assessDeltaReview(answer([], ['DELTA-FINDING 1: FIXED']), b, true);
  if (!a.valid) return fail('S2-partial-refused', a);
  if (a.mustFix.length !== 2 || a.unassessed.length !== 2 || a.deltaFindings.length !== 1) return fail('S2-carry', a);
  return { ok: true };
}

async function securityMustBeJudged(): Promise<SimWorldScenarioOutcome> {
  const sec = '`src/a.ts` writes the session token to the log in plaintext';
  const b = consolidateDeltaBase(base([SAME_THREE[0]!, sec]), [], livePolicy);
  if (!b.security?.[0] || b.mustFix[0] !== sec) return fail('S3-security-not-first', b);
  const a = assessDeltaReview(answer([], ['DELTA-FINDING 2: FIXED']), b, true);
  if (a.valid || a.reason !== 'delta-assessment-incomplete' || a.unassessedSecurity?.[0] !== 1) return fail('S3-security-unjudged-passed', a);
  const judged = assessDeltaReview(answer([], ['DELTA-FINDING 1: FIXED']), b, true);
  if (!judged.valid || judged.mustFix.length !== 1) return fail('S3-judged-security-refused', judged);
  return { ok: true };
}

async function capAndFixed(): Promise<SimWorldScenarioOutcome> {
  const max = livePolicy().deltaPrior?.maxFindings;
  if (max !== 8) return fail('S4-policy-cap', max);
  const distinct = [
    '`src/alpha.ts` never closes the websocket after logout', '`src/bravo.ts` parses dates in local timezone instead of UTC',
    '`src/charlie.ts` retries forever when quota exhausted', '`src/delta.ts` sorts heads lexically so ordering breaks',
    '`src/echo.ts` caches stale manifest across releases', '`src/foxtrot.ts` swallows spawn errors without logging',
    '`src/golf.ts` reads policy file twice per request', '`src/hotel.ts` counts cancelled jobs as landed throughput',
    '`src/india.ts` ignores negative exit status codes', '`src/juliet.ts` builds branch names containing spaces',
    '`src/kilo.ts` leaves temporary worktrees behind forever', '`src/lima.ts` truncates unicode titles mid-character',
  ];
  const b = consolidateDeltaBase(base(distinct), [], livePolicy);
  if (b.mustFix.length !== 8 || b.carried?.length !== 4) return fail('S4-cap', b.consolidation);
  const all = b.mustFix.map((_, i) => `DELTA-FINDING ${i + 1}: FIXED`);
  const a = assessDeltaReview(answer([], all), b, true);
  if (!a.valid || a.mustFix.length !== 4) return fail('S4-carried-lost', a);
  const dropped = consolidateDeltaBase(base([...SAME_THREE]), [SAME_THREE[1]!], livePolicy);
  if (dropped.mustFix.length !== 2 || dropped.consolidation?.droppedFixed !== 1) return fail('S4-fixed-not-dropped', dropped.consolidation);
  return { ok: true };
}

async function revertSwitch(): Promise<SimWorldScenarioOutcome> {
  if (oldPolicy().deltaPrior) return fail('S5-absent-not-off', '');
  const b = consolidateDeltaBase(base([...SAME_THREE]), [], oldPolicy);
  const a = assessDeltaReview(answer([], ['DELTA-FINDING 1: FIXED']), b, true);
  if (a.valid || a.reason !== 'delta-assessment-incomplete') return fail('S5-old-door', a);
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-MUSTFIX-INFLATION-PROOF',
  title: 'Delta prior list: same finding 3 rounds stays flat · partial judgement is a verdict · unjudged security-4 refuses · cap carries · revert switch',
  async run() {
    for (const step of [sameFindingsStayFlat, partialIsVerdict, securityMustBeJudged, capAndFixed, revertSwitch]) {
      const out = await step();
      if (!out.ok) return out;
    }
    return { ok: true };
  },
}];
