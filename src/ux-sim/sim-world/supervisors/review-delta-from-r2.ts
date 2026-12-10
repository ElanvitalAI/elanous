// SIM-WORLD supervisors · REVIEW-DELTA-FROM-R2 (0.4.11 P0 · owner REVIEW-LOOP · OP 12-11 01:4x).
// S: the delta door (assessDeltaReview) exists, yet 37 of 46 model rounds of the 8 PRs the train skipped `round-cap` on 12-10 night
//    were FULL reviews; #45073 ran 7 full rounds in 1.5 h (12-10 08:0x–09:5x Z) — 38 findings, the same finding raised again and again.
// A: from round 2 the verdict is the delta verdict (review-inter-round.yaml delta_from_r2) — each prior must → FIXED/OPEN, a repeat is
//    no new finding, a new must is correctness/safety/data-loss only.
// Scenes (REAL assessDeltaReview · REAL sameFinding · the REAL policy file · LLM 0 · no network):
//   S1 replay #45073 (fixture = the 7 saved rounds): each round from 2 is fed to the delta door as the reviewer's answer under the delta
//      prompt — a finding equal to a prior must is that prior's `OPEN | <its text>`, every other prior is FIXED, an unseen finding is
//      `[NEW-CORRECTNESS]`. Counted before/after: rounds 2–7 new findings 30 → 23 · re-raised as new 12 → 5 · 7 become OPEN carries.
//   S2 security-4: a new security-4 defect in a delta round is kept (marked and unmarked) — the delta filter never drops it.
//   S3 revert switch: delta_from_r2 false/absent → off.
import { readFileSync } from 'node:fs';
import { assessDeltaReview } from '../../../agent-substrate/self-review-cli.js';
import type { ReviewResult } from '../../../agent-substrate/pr-reviewer.js';
import { REVIEW_INTER_ROUND_POLICY_FILE, loadInterRoundPolicy, parseInterRoundPolicy, sameFinding } from '../../../kit/review-loop/inter-round.js';
import rounds45073 from '../../../kit/review-loop/fixtures/review-rounds-45073-1210.json';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
type Round = { head: string; mustFix: string[] };
const base = (mustFix: string[]) => ({ file: 'sim', headCommit: 'a'.repeat(40), mustFix, reviewInputChars: 3000, reviewDurationMs: 3000, result: {} });
const answer = (mustFix: string[], requirements: string[]): ReviewResult => ({ verdict: mustFix.length ? 'fail' : 'pass', mustFix, shouldFix: [], requirements } as unknown as ReviewResult);
/** The 12-10 night numbers this replay must reproduce (measured on the HQ review-results, see the fixture `source`). */
// 출처: measured on this fixture 12-11 — before: rounds 2–7 raise 30 findings, 12 of them a finding of an earlier round; after: 23 new
// (5 of them a finding FIXED in an older round and raised again — the delta door assesses the previous round only) ⊕ 7 OPEN carries.
export const EXPECT_45073 = { rounds: 7, findings: 38, reRaisedBefore: 12, reRaisedAfter: 5, newAfter: 23, openCarried: 7 } as const;

export interface DeltaReplay { rounds: number; findings: number; reRaisedBefore: number; reRaisedAfter: number; newAfter: number; openCarried: number; perRoundNewBefore: number[]; perRoundNewAfter: number[] }

/** Replay rounds through the delta door: before = every finding of a full round counts; after = assessDeltaReview's must list. */
export function replayDelta(rs: readonly Round[]): DeltaReplay {
  const p = loadInterRoundPolicy();
  const seen: string[] = [];
  let reRaisedBefore = 0, reRaisedAfter = 0, newAfter = 0, openCarried = 0, findings = 0;
  const perRoundNewBefore: number[] = [], perRoundNewAfter: number[] = [];
  let prior: string[] | null = null;
  for (const r of rs) {
    findings += r.mustFix.length;
    perRoundNewBefore.push(r.mustFix.length);
    for (const f of r.mustFix) if (seen.some(s => sameFinding(s, f, p))) reRaisedBefore++;
    if (prior === null) { // round 1 is a full review either way
      perRoundNewAfter.push(r.mustFix.length);
      prior = [...r.mustFix];
    } else {
      const req: string[] = [];
      prior.forEach((pf, i) => {
        const still = r.mustFix.find(f => sameFinding(pf, f, p));
        req.push(still ? `DELTA-FINDING ${i + 1}: OPEN | ${still.slice(0, 120)}` : `DELTA-FINDING ${i + 1}: FIXED`);
      });
      const fresh = r.mustFix.filter(f => !prior!.some(pf => sameFinding(pf, f, p)));
      const assessed = assessDeltaReview(answer(fresh.map(f => `[NEW-CORRECTNESS] ${f}`), req), base(prior), true);
      if (!assessed.valid) throw new Error(`delta assessment invalid: ${assessed.reason}`);
      const opens = assessed.deltaFindings.filter(d => d.status === 'open').length;
      const news = assessed.mustFix.length - opens;
      openCarried += opens;
      newAfter += news;
      // A «new» finding after the delta door that equals any finding seen in an EARLIER round = re-raised after it was FIXED.
      for (const f of fresh) if (seen.some(s => sameFinding(s, f, p))) reRaisedAfter++;
      perRoundNewAfter.push(news);
      prior = assessed.mustFix;
    }
    seen.push(...r.mustFix);
  }
  return { rounds: rs.length, findings, reRaisedBefore, reRaisedAfter, newAfter, openCarried, perRoundNewBefore, perRoundNewAfter };
}

async function replay45073(): Promise<SimWorldScenarioOutcome> {
  const rs = (rounds45073 as { rounds: Round[] }).rounds;
  const out = replayDelta(rs);
  if (out.rounds !== EXPECT_45073.rounds || out.findings !== EXPECT_45073.findings) return fail('S1-fixture-shape', out);
  if (out.reRaisedBefore !== EXPECT_45073.reRaisedBefore) return fail('S1-before-not-reproduced', out);
  // After: a finding of the immediately previous round never comes back as «new» (it is that prior's OPEN line).
  if (out.reRaisedAfter !== EXPECT_45073.reRaisedAfter || out.newAfter !== EXPECT_45073.newAfter || out.openCarried !== EXPECT_45073.openCarried) return fail('S1-after', out);
  return { ok: true };
}

async function security4Kept(): Promise<SimWorldScenarioOutcome> {
  const prior = ['`b.ts` drops the row when the lock is held'];
  const sec = '`a.ts` writes the session token to the log in plaintext';
  for (const [preserve, text] of [[true, sec], [true, `[NEW-SAFETY] ${sec}`], [false, `[NEW-SAFETY] ${sec}`]] as const) {
    const a = assessDeltaReview(answer([text], ['DELTA-FINDING 1: FIXED']), base(prior), preserve);
    if (!a.valid || !a.mustFix.some(m => m.includes('session token'))) return fail('S2-security-dropped', { preserve, text, a });
  }
  return { ok: true };
}

async function revertSwitch(): Promise<SimWorldScenarioOutcome> {
  const text = readFileSync(REVIEW_INTER_ROUND_POLICY_FILE, 'utf8');
  if (!parseInterRoundPolicy(text).deltaFromR2) return fail('S3-live-policy-off', 'delta_from_r2');
  if (parseInterRoundPolicy(text.replace(/^delta_from_r2: true$/mu, 'delta_from_r2: false')).deltaFromR2) return fail('S3-false-not-off', '');
  if (parseInterRoundPolicy(text.replace(/^delta_from_r2: true\n/mu, '')).deltaFromR2) return fail('S3-absent-not-off', '');
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-DELTA-FROM-R2-PROOF',
  title: 'From round 2 the verdict is the delta verdict: #45073 12-10 replay (re-raised findings before/after) · security-4 kept · revert switch',
  async run() {
    for (const step of [replay45073, security4Kept, revertSwitch]) {
      const out = await step();
      if (!out.ok) return out;
    }
    return { ok: true };
  },
}];
