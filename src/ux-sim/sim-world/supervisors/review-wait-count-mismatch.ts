// SIM-WORLD supervisors · REVIEW-WAIT-COUNT-MISMATCH — GOAL-REVIEW-WAIT-COUNT-MISMATCH-PROOF (contract C1 · E1 · U1).
// 12-10 04:4x live: the guardian's review stage signal said «대기 39 · p50 ~2095분» while the review loop held 13 (all capped /
// settled / over-cap) and ran 0 — the signal counted every `requested` row left in the ONE review ledger (34 on closed/merged PRs or
// superseded heads · 5 on PRs the land graph moved to merge-conflict). Test universe: the REAL review ledger store (temp state root)
// ⊕ the REAL loop plan (planReviewTick) ⊕ the REAL split (reviewWaitSplit) ⊕ the REAL guardian read (measureReviewActivity).
// LLM 0 · no network · literal expectations.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyReviewLoopState, planReviewTick, reviewWaitSplit, type ReviewLoopPolicy, type ReviewLoopState, type ReviewWait } from '../../../kit/review-loop/index.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, requestReview, type ReviewIo } from '../../../kit/stage-ledger/review.js';
import { measureReviewActivity } from '../../../kit/stage-slots/live.js';
import { reviewWaitP50Min, type StageSignal } from '../../../kit/stage-slots/index.js';
import { reviewHealth, reviewWaitingOf } from '../../../kit/bottleneck-doctor/live.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const NOW = new Date('2026-12-10T04:47:00+09:00');
const REQUESTED = new Date(NOW.getTime() - 2095 * 60_000);
const POLICY: ReviewLoopPolicy = { overloadStreakMax: 3, overloadCoolMin: 30, noResultMin: 40, retryMax: 2, retryExpireMin: 120, sameHeadRunMax: 3, reviewWaitingMax: 0, trainRequestMaxAgeMin: 180 };
const head = (n: number): string => n.toString(16).padStart(40, 'a');

/** A temp state root whose review ledger holds `loop` (the heads the loop still lists) ⊕ `dead` (rows nobody lists any more). */
function world(loop: readonly number[], dead: readonly number[]): { root: string; io: ReviewIo } {
  const root = mkdtempSync(join(tmpdir(), 'sim-review-wait-'));
  const { policy, errors } = loadReviewStagePolicy();
  if (!policy) throw new Error(`review stage policy unreadable: ${errors.join(' · ')}`);
  const io: ReviewIo = { store: fileReviewLedgerStore(root), policy, pidAlive: () => false };
  for (const pr of [...loop, ...dead]) {
    const r = requestReview(io, { pr, head: head(pr), actor: 'REVIEW-LOOP', via: 'review-loop', reason: 'sim' }, REQUESTED);
    if (!r.ok) throw new Error(`ledger request #${pr}: ${r.reason}`);
  }
  return { root, io };
}

/** The loop's tick → its KPI split written where the guardian reads it (as the review-loop body writes `fresh.kpi`). */
function loopTick(root: string, waits: readonly ReviewWait[], state: ReviewLoopState, free: number, at: Date = NOW) {
  const plan = planReviewTick({ waits, now: NOW, state, runStates: new Map(), hasResult: () => false, free, policy: POLICY,
    decide: () => ({ reviewer: 'terra', line: 'terra' }) });
  const split = reviewWaitSplit(plan, []);
  const home = join(root, 'loop-agents', 'review-loop');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'review-loop.json'), JSON.stringify({ ...state, kpi: { review_waiting: plan.waiting, running: 0, cap: free, at: at.toISOString(), split } }));
  return { plan, split };
}

const waitOf = (pr: number): ReviewWait => ({ pr, head: head(pr), since: REQUESTED.toISOString() });
const guardian = (root: string) => measureReviewActivity(NOW.getTime() - 3_600_000, { stateRoot: root, nowMs: NOW.getTime(), pidAlive: () => false, splitMaxAgeMin: 15 });

/** C1 · E1 · U1: 13 loop waits (capped by the review door) ⊕ 26 ledger-only heads → the guardian reports waiting 0 · blocked 13 ·
 *  ledger-only 26 (was: waiting 39 · p50 ~2095 min) — the same split the loop holds, the difference named per class. */
async function liveShape(): Promise<SimWorldScenarioOutcome> {
  const loop = Array.from({ length: 13 }, (_, i) => 44700 + i);
  const dead = Array.from({ length: 26 }, (_, i) => 43100 + i);
  const { root } = world(loop, dead);
  const state: ReviewLoopState = { ...emptyReviewLoopState(), capHeld: Object.fromEntries(loop.map(pr => [`${pr}@${head(pr).slice(0, 12)}`, { pr, head: head(pr), at: REQUESTED.toISOString(), why: 'review-cap-exceeded r5' }])) };
  const { plan, split } = loopTick(root, loop.map(waitOf), state, 40);
  if (plan.waiting !== 13 || plan.steps.some(s => s.action === 'review')) return fail('C1-loop-plan', { waiting: plan.waiting, steps: plan.steps.map(s => s.action) });
  if (split.supply !== 0 || split.blocked !== 13) return fail('E1-capped-is-blocked', split);
  const g = guardian(root);
  if (g.waiting !== 0 || g.blocked !== 13 || g.ledgerOnly !== 26) return fail('U1-guardian-split', g);
  if ((g.waitMinutes ?? []).length !== 0) return fail('U1-no-dead-wait-minutes', g.waitMinutes);
  return { ok: true };
}

/** Supply that only waits for a slot is waiting (with its age) — the stage cap can grow for it. */
async function slotWaitIsSupply(): Promise<SimWorldScenarioOutcome> {
  const loop = [44801, 44802, 44803, 44804, 44805];
  const { root } = world(loop, [43201, 43202]);
  const { plan, split } = loopTick(root, loop.map(waitOf), emptyReviewLoopState(), 0);
  if (plan.slotWaits.length !== 5 || split.supply !== 5 || split.blocked !== 0) return fail('slot-wait-supply', { slotWaits: plan.slotWaits.length, split });
  const g = guardian(root);
  if (g.waiting !== 5 || g.ledgerOnly !== 2 || (g.waitMinutes ?? []).length !== 5 || Math.round(g.waitMinutes![0]!) !== 2095) return fail('slot-wait-guardian', g);
  return { ok: true };
}

/** A launched review is neither waiting nor blocked (it becomes inflight on the next read). */
async function launchedIsNotWaiting(): Promise<SimWorldScenarioOutcome> {
  const loop = [44901, 44902];
  const { root } = world(loop, []);
  const { plan, split } = loopTick(root, loop.map(waitOf), emptyReviewLoopState(), 40);
  if (plan.steps.filter(s => s.action === 'review').length !== 2 || split.supply !== 0 || split.blocked !== 0) return fail('launched', { steps: plan.steps.map(s => s.action), split });
  return { ok: true };
}

/** A stale split (the loop wrote none within the max age) → the guardian falls back to the ledger count (no guessed zero). */
async function staleSplitFallsBack(): Promise<SimWorldScenarioOutcome> {
  const { root } = world([45001], [45002, 45003]);
  loopTick(root, [waitOf(45001)], emptyReviewLoopState(), 0, new Date(NOW.getTime() - 60 * 60_000));
  const g = guardian(root);
  if (g.waiting !== 3 || g.blocked !== undefined || g.ledgerOnly !== undefined) return fail('stale-split-fallback', g);
  return { ok: true };
}

/** ② ③ dead 9 ⊕ live 0: the guardian's review p50 is the newest row's (empty queue → null, not the hour's old snapshots) and the
 *  bottleneck doctor judges the loop's supply 0 → review not red, even with a long tick gap (was: ledger 39 → red). */
async function deadOnlyNotRed(): Promise<SimWorldScenarioOutcome> {
  const loop = Array.from({ length: 9 }, (_, i) => 45100 + i);
  const { root } = world(loop, Array.from({ length: 30 }, (_, i) => 43300 + i));
  const state: ReviewLoopState = { ...emptyReviewLoopState(), capHeld: Object.fromEntries(loop.map(pr => [`${pr}@${head(pr).slice(0, 12)}`, { pr, head: head(pr), at: REQUESTED.toISOString(), why: 'review-cap-exceeded r5' }])) };
  loopTick(root, loop.map(waitOf), state, 14);
  const g = guardian(root);
  if (g.waiting !== 0 || g.blocked !== 9 || g.ledgerOnly !== 30) return fail('dead-only-guardian', g);
  const t = NOW.getTime();
  const row = (minAgo: number, waiting: number, ages: number[]): StageSignal => ({ at: t - minAgo * 60_000, stage: 'review', waiting, cap: 8, done: 0, refused: {}, waitMinutes: ages });
  const p50 = reviewWaitP50Min([row(30, 14, [2259, 2260, 2270]), row(20, 14, [2269, 2270]), row(1, g.waiting, [...(g.waitMinutes ?? [])])], t, 60);
  if (p50 !== null) return fail('dead-only-p50', p50);
  const live = reviewWaitP50Min([row(30, 14, [2259]), row(1, 2, [10, 30])], t, 60);
  if (live !== 20) return fail('live-p50-latest-row', live);
  const policy = { review: { waiting_max: 0, tick_gap_min: 30, backoff_sec: 600 } } as unknown as Parameters<typeof reviewHealth>[3];
  const waiting = reviewWaitingOf(root, t, 39, 15);
  if (waiting !== 0 || reviewHealth(waiting, 120, null, policy) !== 0) return fail('doctor-not-red', { waiting, health: reviewHealth(waiting, 120, null, policy) });
  if (reviewWaitingOf(join(root, 'none'), t, 39, 15) !== 39) return fail('doctor-fallback-ledger', null);
  return { ok: true };
}

/** A loop tick gap past the signal age (live 12-10 08:27: 14 min > 12) keeps the split as the source — fresh = within the KPI
 *  window (policy kpi_window_min) · the dead rows never come back as «대기 39». */
async function tickGapKeepsSplit(): Promise<SimWorldScenarioOutcome> {
  const loop = [45201, 45202, 45203];
  const { root } = world(loop, Array.from({ length: 36 }, (_, i) => 43400 + i));
  const state: ReviewLoopState = { ...emptyReviewLoopState(), capHeld: Object.fromEntries(loop.map(pr => [`${pr}@${head(pr).slice(0, 12)}`, { pr, head: head(pr), at: REQUESTED.toISOString(), why: 'review-cap-exceeded r5' }])) };
  loopTick(root, loop.map(waitOf), state, 14, new Date(NOW.getTime() - 14 * 60_000));
  const g = measureReviewActivity(NOW.getTime() - 3_600_000, { stateRoot: root, nowMs: NOW.getTime(), pidAlive: () => false });
  if (g.waiting !== 0 || g.blocked !== 3 || g.ledgerOnly !== 36) return fail('tick-gap-keeps-split', g);
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-WAIT-COUNT-MISMATCH-PROOF',
  title: 'The guardian review stage signal counts the review loop\'s own split (supply · blocked) and names ledger-only rows — 13 loop waits ⊕ 26 dead rows report waiting 0 · blocked 13 · ledger-only 26',
  async run() {
    for (const step of [liveShape, slotWaitIsSupply, launchedIsNotWaiting, staleSplitFallsBack, deadOnlyNotRed, tickGapKeepsSplit]) {
      const out = await step();
      if (!out.ok) return out;
    }
    return { ok: true };
  },
}];
