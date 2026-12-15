// SIM-WORLD supervisors · REVIEW-LOOP-CANDIDATES-MATCH-TRAIN-HOLD (contract C1 · E1 · U1).
// 12-15 02:20 KST live: the land train held 15 PRs «review pending before boarding · no clearing review on this PR-own diff» and wrote a
// fresh `land-train` ask every hold backoff, while the review loop listed 0 candidates and counted review_waiting 3. 13 of the 15 had a
// settled classified FAIL on an equal-identity OLDER head (a main merge since): the train's admission never carries a classified
// (#43779 proof) review across heads, so it asks for this head — and the loop's plan skipped the ask silently because «the same PR-own
// diff was already settled». The other 2 were held by the review door's r5 cap (over-cap route · data, not this gap).
// Test universe: the REAL review ledger store (temp state root) ⊕ the train's REAL ask door (dispatchTrainReview) ⊕ the loop's REAL
// ask reader (trainRequestWaits over projectReviewLedger) ⊕ the REAL plan (planReviewTick). LLM 0 · no network · literal expectations.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decide, type Facts } from '../../../land-graph/land-graph.js';
import { dispatchTrainReview } from '../../../land-graph/train/review-dispatch.js';
import { emptyReviewLoopState, mergeWaits, planReviewTick, runKey, trainRequestWaits, type ReviewLoopPolicy, type ReviewLoopState, type ReviewWait, type VerdictRow } from '../../../kit/review-loop/index.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, projectReviewLedger, type ReviewIo } from '../../../kit/stage-ledger/review.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const NOW = new Date('2026-12-15T02:20:00+09:00');
const SETTLED_AT = new Date('2026-12-12T23:48:29+09:00').toISOString();
const POLICY: ReviewLoopPolicy = { overloadStreakMax: 3, overloadCoolMin: 30, noResultMin: 40, retryMax: 2, retryExpireMin: 120, sameHeadRunMax: 3, reviewWaitingMax: 0, trainRequestMaxAgeMin: 720 };
const TRAIN_REPO = '${hq.root}/latest';
/** The FAIL head the loop settled (`gen` a) and the head the train asks for after a main merge (`gen` b) — the same PR-own diff. */
const headOf = (pr: number, gen: 'a' | 'b' | 'c'): string => `${pr.toString(16)}${gen.repeat(40)}`.slice(0, 40);
const idOf = (pr: number): string => `${pr.toString(16)}`.padEnd(64, 'e');

/** The 13 live PRs whose current head repeats a settled FAIL's PR-own diff · the 2 the review door capped at r5. */
const LIVE_SAME_DIFF = [44082, 44393, 45282, 45806, 45814, 45831, 45857, 45860, 45870, 45910, 45934, 45949, 45959];
const LIVE_CAPPED = [46009, 46224];

function ledger(): ReviewIo {
  const root = mkdtempSync(join(tmpdir(), 'sim-review-cand-train-hold-'));
  const { policy, errors } = loadReviewStagePolicy();
  if (!policy) throw new Error(`review stage policy unreadable: ${errors.join(' · ')}`);
  return { store: fileReviewLedgerStore(root), policy, pidAlive: () => false };
}

/** The train's ask for pr@head through its REAL door (as pickTrain's reviewAskAhead does every pick). */
function trainAsks(io: ReviewIo, prs: readonly number[], gen: 'b' | 'c' = 'b', at: Date = NOW): void {
  for (const pr of prs) {
    const d = dispatchTrainReview(io, pr, headOf(pr, gen), at, { refreshAfterMs: 600_000, trainRepo: TRAIN_REPO });
    if (d.state === 'unwritable') throw new Error(`train ask #${pr}: ${d.line}`);
  }
}

/** The loop's REAL reader of the train's asks. */
function trainWaits(io: ReviewIo): ReviewWait[] {
  const read = io.store.read();
  if (!read.ok) throw new Error(`ledger unreadable: ${read.error ?? ''}`);
  return trainRequestWaits(projectReviewLedger(read.rows), NOW.getTime(), POLICY.trainRequestMaxAgeMin);
}

const failRow = (pr: number, head: string): VerdictRow => ({ at: SETTLED_AT, pr, head, reviewer: 'terra', verdict: 'fail', disposition: 'author-card', must: ['core finding (synthetic)'], edge: [], rejected: [] });

/** The loop's state as live: each PR's settled FAIL keyed by its PR-own diff identity (`pr@id:…`) on the OLDER head. */
function liveState(prs: readonly number[], capped: readonly number[] = [], settledGen: 'a' | 'b' = 'a'): ReviewLoopState {
  return {
    ...emptyReviewLoopState(),
    settled: Object.fromEntries(prs.map(pr => [runKey(pr, headOf(pr, settledGen), idOf(pr)), failRow(pr, headOf(pr, settledGen))])),
    capHeld: Object.fromEntries(capped.map(pr => [runKey(pr, headOf(pr, 'b'), idOf(pr)), { pr, head: headOf(pr, 'b'), at: SETTLED_AT, why: 'waiver-needed · review-cap-exceeded' }])),
  };
}

/** Heads a and b of a PR share the PR-own diff (a main merge between them) · head c is a new own diff. */
const identityKey = (pr: number, head: string): string | null => head.endsWith('c') ? `${idOf(pr).slice(0, 60)}cccc` : idOf(pr);
const sameIdentity = (pr: number, oldHead: string, newHead: string): boolean => identityKey(pr, oldHead) === identityKey(pr, newHead);

function plan(waits: readonly ReviewWait[], state: ReviewLoopState, free: number) {
  return planReviewTick({ waits, now: NOW, state, runStates: new Map(), hasResult: () => false, free, policy: POLICY, sameIdentity, identityKey,
    decide: () => ({ reviewer: 'terra', line: 'terra' }) });
}
const reviewed = (p: ReturnType<typeof plan>) => p.steps.filter(s => s.action === 'review').map(s => (s as { pr: number }).pr).sort((a, b) => a - b);

/** C1: the live shape — 13 train asks on a head whose PR-own diff carries a settled classified FAIL of an older head + 2 r5-capped —
 *  the loop plans a review of each of the 13 asked heads (exact head) and the 2 capped ones stay on the over-cap route; with fewer
 *  free slots the rest are counted waiting (the KPI no longer hides them). Before: 0 reviews · waiting 2. */
async function liveShape(): Promise<SimWorldScenarioOutcome> {
  const io = ledger();
  trainAsks(io, [...LIVE_SAME_DIFF, ...LIVE_CAPPED]);
  const waits = trainWaits(io);
  if (waits.length !== 15 || waits.some(w => !w.trainAskedAt || !w.head.endsWith('b'))) return fail('C1-train-asks-read', waits.map(w => `${w.pr}@${w.head.slice(-4)}`));
  const state = liveState(LIVE_SAME_DIFF, LIVE_CAPPED);
  const full = plan(waits, state, 20);
  if (JSON.stringify(reviewed(full)) !== JSON.stringify(LIVE_SAME_DIFF)) return fail('C1-asked-heads-reviewed', reviewed(full));
  const steps = full.steps.filter(s => s.action === 'review') as Array<{ pr: number; head: string }>;
  if (steps.some(s => s.head !== headOf(s.pr, 'b'))) return fail('C1-exact-asked-head', steps.map(s => `${s.pr}@${s.head.slice(-4)}`));
  const notes = full.steps.filter(s => s.action === 'over-cap-note').map(s => (s as { pr: number }).pr).sort((a, b) => a - b);
  if (JSON.stringify(notes) !== JSON.stringify(LIVE_CAPPED) || full.waiting !== 2) return fail('C1-capped-stay-capped', { notes, waiting: full.waiting });
  const tight = plan(waits, state, 4);
  if (reviewed(tight).length !== 4 || tight.waiting !== 11 || tight.slotWaits.length !== 9) return fail('C1-honest-waiting', { reviews: reviewed(tight).length, waiting: tight.waiting, slotWaits: tight.slotWaits.length });
  return { ok: true };
}

/** E1: the boundaries the identity carry still owns. */
async function edges(): Promise<SimWorldScenarioOutcome> {
  const pr = 45831;
  // a) the asked head itself settled → no second review (the ask is answered · no re-review loop)
  const io = ledger(); trainAsks(io, [pr]);
  const answered = plan(trainWaits(io), liveState([pr], [], 'b'), 4);
  if (answered.steps.length !== 0 || answered.waiting !== 0) return fail('E1a-exact-head-settled-answers', { steps: answered.steps.map(s => s.action), waiting: answered.waiting });
  // b) a land-graph wait (no train ask) on the merged head keeps the identity carry: one review per PR-own diff
  const landOnly: ReviewWait = { pr, head: headOf(pr, 'b'), since: SETTLED_AT };
  const carried = plan([landOnly], liveState([pr]), 4);
  if (carried.steps.length !== 0 || carried.waiting !== 0) return fail('E1b-land-wait-identity-carry', { steps: carried.steps.map(s => s.action), waiting: carried.waiting });
  // c) a land wait merged with the train's ask on the same head carries the ask (trainAskedAt) → the asked head is reviewed
  const merged = mergeWaits([landOnly], trainWaits(io), sameIdentity);
  const mergedPlan = plan(merged, liveState([pr]), 4);
  if (merged.length !== 1 || !merged[0]!.trainAskedAt || JSON.stringify(reviewed(mergedPlan)) !== JSON.stringify([pr])) return fail('E1c-merged-ask-reviewed', { merged, steps: mergedPlan.steps.map(s => s.action) });
  // d) a review of the equal-identity older head still in flight → no second start (wait for it)
  const inFlight: ReviewLoopState = { ...liveState([]), runs: [{ pr, head: headOf(pr, 'a'), reviewer: 'terra', token: 't', pid: 1, startedAt: SETTLED_AT, attempt: 1, log: '/dev/null', runKey: runKey(pr, headOf(pr, 'a'), idOf(pr)) }] };
  const busy = planReviewTick({ waits: trainWaits(io), now: NOW, state: inFlight, runStates: new Map([[runKey(pr, headOf(pr, 'a')), 'running' as const]]), hasResult: () => false, free: 4, policy: POLICY, sameIdentity, identityKey, decide: () => ({ reviewer: 'terra', line: 'terra' }) });
  if (busy.steps.some(s => s.action === 'review')) return fail('E1d-in-flight-no-second-start', busy.steps.map(s => s.action));
  // e) the train asks a NEW own diff (head c) → reviewed as before (the fix does not narrow a real change)
  const io2 = ledger(); trainAsks(io2, [pr], 'c');
  const fresh = plan(trainWaits(io2), liveState([pr]), 4);
  if (JSON.stringify(reviewed(fresh)) !== JSON.stringify([pr])) return fail('E1e-new-own-diff-reviewed', fresh.steps.map(s => s.action));
  return { ok: true };
}

/** U1: synthetic event at the real entry point — the train's ask door writes one ask on the merged head into the ledger, the loop reads
 *  it through its own reader, plans the exact head; a re-ask inside the hold backoff is deduped (one ledger row per refresh window). */
async function event(): Promise<SimWorldScenarioOutcome> {
  const io = ledger();
  const pr = 45282;
  trainAsks(io, [pr]);
  trainAsks(io, [pr], 'b', new Date(NOW.getTime() + 60_000));
  const read = io.store.read();
  const rows = read.ok ? read.rows.filter(r => r.subject === `${pr}@${headOf(pr, 'b')}`) : [];
  if (rows.length !== 1) return fail('U1-one-ask-row', rows.length);
  const p = plan(trainWaits(io), liveState([pr]), 1);
  const step = p.steps.find(s => s.action === 'review') as { pr: number; head: string; trainRepo?: string; target: string } | undefined;
  if (!step || step.head !== headOf(pr, 'b') || step.trainRepo !== TRAIN_REPO || step.target !== runKey(pr, headOf(pr, 'b'), idOf(pr))) return fail('U1-review-step', step ?? p.steps);
  return { ok: true };
}

/** #46492 r1 edges ① ②: a land-graph row still naming the equal-identity OLDER head (its decision not yet superseded) next to the
 *  train's ask on the new head — ① merged, the wait keeps the train's head · ② left unmerged (a cold identity memo at merge time),
 *  the old-head land wait yields to the ask in either order — so exactly one review of the asked head is planned, settled or not. */
async function staleLand(): Promise<SimWorldScenarioOutcome> {
  const pr = 45831;
  const io = ledger(); trainAsks(io, [pr]);
  const train = trainWaits(io);
  const landOld: ReviewWait = { pr, head: headOf(pr, 'a'), since: SETTLED_AT };
  const merged = mergeWaits([landOld], train, sameIdentity);
  if (merged.length !== 1 || merged[0]!.head !== headOf(pr, 'b') || !merged[0]!.trainAskedAt) return fail('S1-merge-keeps-train-head', merged);
  const one = plan(merged, liveState([pr]), 4);
  const heads = (p: ReturnType<typeof plan>) => p.steps.filter(s => s.action === 'review').map(s => (s as { head: string }).head.slice(-4));
  if (JSON.stringify(heads(one)) !== JSON.stringify(['bbbb'])) return fail('S1-merged-asked-head-reviewed', one.steps.map(s => s.action));
  for (const [name, waits] of [['S2-old-first', [landOld, ...train]], ['S2-ask-first', [...train, landOld]]] as const) {
    const settled = plan(waits, liveState([pr]), 4);
    if (JSON.stringify(heads(settled)) !== JSON.stringify(['bbbb'])) return fail(`${name}-settled`, settled.steps.map(s => `${s.action}:${s.target}`));
    const unsettled = plan(waits, liveState([]), 4);
    if (JSON.stringify(heads(unsettled)) !== JSON.stringify(['bbbb'])) return fail(`${name}-one-review`, unsettled.steps.map(s => `${s.action}:${s.target}`));
  }
  // a land wait on a DIFFERENT own diff of the same PR is not swallowed by the ask (two diffs → two reviews, as before)
  const landOther: ReviewWait = { pr, head: headOf(pr, 'c'), since: SETTLED_AT };
  const both = plan([landOther, ...train], liveState([]), 4);
  if (JSON.stringify(heads(both).sort()) !== JSON.stringify(['bbbb', 'cccc'])) return fail('S3-other-diff-kept', both.steps.map(s => `${s.action}:${s.target}`));
  // #46503 r1: a land row on the ASKED head itself (no train mark) ahead of the ask, an older equal-identity head settled — the ask
  // still gets its one review (the plain wait yields instead of being settle-skipped and then deduping the ask away)
  const landSame: ReviewWait = { pr, head: headOf(pr, 'b'), since: SETTLED_AT };
  for (const [name, waits] of [['S4-same-head-first', [landSame, ...train]], ['S4-ask-first', [...train, landSame]]] as const) {
    const settled = plan(waits, liveState([pr]), 4);
    if (JSON.stringify(heads(settled)) !== JSON.stringify(['bbbb'])) return fail(`${name}-settled`, settled.steps.map(s => `${s.action}:${s.target}`));
    const unsettled = plan(waits, liveState([]), 4);
    if (JSON.stringify(heads(unsettled)) !== JSON.stringify(['bbbb'])) return fail(`${name}-one-review`, unsettled.steps.map(s => `${s.action}:${s.target}`));
  }
  const combined = plan([landOld, landSame, landOther, ...train], liveState([pr]), 4);
  if (JSON.stringify(heads(combined).sort()) !== JSON.stringify(['bbbb', 'cccc'])) {
    return fail('S5-stale-and-same-head-waits-yield', combined.steps);
  }
  const asked = combined.steps.find(step => step.action === 'review' && step.head === headOf(pr, 'b'));
  if (!asked || !('trainRepo' in asked) || asked.trainRepo !== TRAIN_REPO) {
    return fail('S5-review-keeps-train-routing', asked);
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REVIEW-LOOP-CANDIDATES-MATCH-TRAIN-HOLD',
    title: 'The review loop plans a review of every head the land train asks for — 13 train asks on a head whose PR-own diff carries an older settled classified FAIL become 13 exact-head reviews (was 0) · 2 r5-capped stay over-cap · fewer slots count as waiting',
    run: liveShape,
  },
  {
    id: 'REVIEW-LOOP-CANDIDATES-MATCH-TRAIN-HOLD-EDGES',
    title: 'Identity carry is kept where the train does not ask: an exact-head settle answers the ask · a land-only wait still carries · an in-flight equal-identity review blocks a second start · a new own diff is reviewed',
    run: edges,
  },
  {
    id: 'REVIEW-LOOP-CANDIDATES-MATCH-TRAIN-HOLD-EVENT',
    title: 'One train ask written through the real ask door (deduped inside the hold backoff) is read by the loop\'s own reader and planned on the exact asked head and checkout',
    run: event,
  },
  {
    id: 'REVIEW-LOOP-CANDIDATES-MATCH-TRAIN-HOLD-STALE-LAND',
    title: 'A land row still naming the equal-identity older head never hides the train\'s ask: merged, the wait keeps the asked head · unmerged, the old-head wait yields in either order — one review of the asked head',
    run: staleLand,
  },
  {
    id: 'GOAL-LAND-REPAIR-46508-PROOF',
    title: 'Stale review waits yield and the repaired head requires its own green receipt',
    async run(ctx) {
      const review = await staleLand();
      if (!review.ok) return review;
      const head = 'b'.repeat(40);
      const oldHead = 'a'.repeat(40);
      const focused = ['src/kit/review-loop/review-loop.test.ts'];
      const facts: Facts = {
        pr: { number: 46508, head, title: 'Preserve review of the train-asked head', base: 'main',
          state: 'OPEN', draft: false, author: 'fixture', files: ['src/kit/review-loop/index.ts'] },
        receipt: { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head, host: 'fixture', focused },
        olderReceiptHead: null, focused: { pass: 1, fail: 0 }, hold: null, security: [], landedBefore: false,
      };
      const outcomes = {
        green: decide(facts).action,
        stale: decide({ ...facts, receipt: null, olderReceiptHead: oldHead }).cls,
        conflict: decide({ ...facts, receipt: { ...facts.receipt!, red: { failed: [{ name: 'merge-main', exit: 1 }] } } }).cls,
        red: decide({ ...facts, focused: { pass: 0, fail: 1 } }).cls,
      };
      ctx.recorder.event('land.repair.admission', outcomes);
      return outcomes.green === 'land' && outcomes.stale === 'stale-head' &&
        outcomes.conflict === 'merge-conflict' && outcomes.red === 'baseline-failing-focused'
        ? { ok: true } : fail('repair-admission', outcomes);
    },
  },
];
