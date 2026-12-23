// REVIEW-LOOP-ACT-BODY — the review loop pulls its OWN reviewer-swap lever through the shared self-breach door
// (COORD-ACT-BODY-COMMON · graphs/policies/self-breach-levers.yaml actors.REVIEW-LOOP) when its review-waiting KPI
// (review_oldest_queued_min, read from the stage-capacity table) is breached.
// Real entry: subRxAtDoor (src/kit/elan-organ/rx-levers-live.ts) → liveSelfBreachTick → liveSelfLevers (self-breach-act.ts).
// Replaced: only the outside readings of the review mix (accounts · quota — reviewFacts). The stage table, the review ledger and the
// review-loop state are seeded as inputs; the KPI value, the lever choice and the swap are the product's.
//   C1  the oldest queued ask 90 min (> 30) · the table names no queued PR → review-queued-refire fails with its reason → reviewer-swap
//       takes terra (two overload answers in the hour) out · claude-acp stays · a second tick 5 min later does not pull again (settling)
//   E1  the other reviewer has no account → terra is the last reviewer standing → never swapped · the breach goes up to TC with the reason
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadElanLedgerPolicy, readRx, rxPath } from '../../../kit/elan-ledger/index.js';
import { subRxAtDoor } from '../../../kit/elan-organ/rx-levers-live.js';
import { liveSelfBreachTick, liveSelfLevers, loadSelfBreachPolicy, selfBreachLogPath, type SelfBreachResult } from '../../../kit/elan-organ/self-breach-act.js';
import { emptyReviewLoopState, readReviewLoopState, writeReviewLoopState } from '../../../kit/review-loop/index.js';
import { foldStageTable, type StageReadings } from '../../../kit/stage-capacity/index.js';
import { loadStageCapacity, writeTable } from '../../../kit/stage-capacity/live.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, recordReviewResult, requestReview } from '../../../kit/stage-ledger/review.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { reviewFacts } from './REVIEWER-SWAP-BLAMES-ITS-OWN-FAILURES.js';

const ID = 'REVIEW-LOOP-ACT-BODY';
const NOW = Date.parse('2026-12-23T06:00:00.000Z');
const MIN = 60_000;
const HEAD = 'b'.repeat(40);
const at = (min: number) => new Date(NOW + min * MIN);
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

type Run = { reviewer: string; min: number; end: 'done' | 'overload' };
const RUNS: readonly Run[] = [
  { reviewer: 'claude-acp', min: -50, end: 'done' },
  { reviewer: 'terra', min: -30, end: 'overload' },
  { reviewer: 'terra', min: -20, end: 'overload' },
];

/** The meter readings of the stage table (inputs) — the oldest queued review ask 90 min, no queued PR named. */
const readings = (): StageReadings => ({
  claimable: 10, handsWorking: 20, handsLive: 20, idleWithWork: null, submitsPerHour: 10, pregateGreensPerHour: 10, pregateRedsPerHour: 2,
  pregateWaiting: 1, pregateOldestMin: 5, pregateRoom: 13, reviewRequestsPerHour: 20, reviewResultsPerHour: 15, reviewWaiting: 6, reviewOldestMin: 90,
  reviewQueuedOldest: [], trainTakenPerHour: 10, trainQueue: 20, landsPerHour: 10,
  window: { taken: 40, landed: 38, reviewResults: 100, reviewPassed: 70, pregateDone: 120, pregateGreen: 60, submits: 120, handsWorkingMean: 20 },
  reviewers: [{ reviewer: 'terra', assigned: 3, lastResultAt: NOW - 20 * MIN }, { reviewer: 'claude-acp', assigned: 3, lastResultAt: NOW - 50 * MIN }],
});

function seed(root: string): string {
  const home = join(root, 'loop-agents', 'review-loop');
  mkdirSync(home, { recursive: true });
  const io = { store: fileReviewLedgerStore(root), policy: loadReviewStagePolicy().policy! };
  const state = emptyReviewLoopState();
  for (const [i, run] of RUNS.entries()) {
    const when = at(run.min), pr = 51000 + i;
    requestReview(io, { pr, head: HEAD, actor: 'REVIEW-LOOP', via: 'review-loop' }, when);
    recordReviewResult(io, { pr, head: HEAD, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: run.reviewer, reviewed: run.end === 'done', verdict: run.end === 'done' ? 'warn' : null,
      ...(run.end === 'overload' ? { overload: true } : {}), failed: run.end === 'overload', failureReason: run.end === 'done' ? null : 'the reviewer gave no answer' }, when);
    (state.picks as { at: string; pr: number; reviewer: string }[]).push({ at: when.toISOString(), pr, reviewer: run.reviewer });
  }
  writeReviewLoopState(home, state);
  const r = readings();
  writeTable(root, foldStageTable(r, 50, loadStageCapacity(undefined, undefined, root), NOW - MIN), r);
  return home;
}

/** The real door with the outside readings replaced (accounts · quota) — the binding, the lever bodies and the tick are the product's. */
const door = (root: string, home: string, now: Date, claudeAccount: string | null) => subRxAtDoor(root, 'review-loop', home, now, undefined,
  (r, a, n) => liveSelfBreachTick(r, a, n, (address, stateRoot, policy) => liveSelfLevers(address, stateRoot, policy, reviewFacts(n.getTime(), claudeAccount))));

const resultOf = (s: ReturnType<typeof subRxAtDoor>): SelfBreachResult | null => (s.selfBreach && !('error' in s.selfBreach) ? s.selfBreach : null);
const logRows = (root: string) => readFileSync(selfBreachLogPath(root, 'REVIEW-LOOP'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { result: string; lever?: string });

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const rule = loadSelfBreachPolicy().actors['REVIEW-LOOP'];
  if (!rule || rule.kpi !== 'review_oldest_queued_min' || !rule.levers.some(l => l.lever === 'reviewer-swap')) return fail('policy: REVIEW-LOOP must list reviewer-swap on review_oldest_queued_min', rule);

  // C1 + U1: breached → the door pulls reviewer-swap on its own breach
  const u1 = join(ctx.universeRoot, 'swap');
  const home1 = seed(u1);
  const s1 = door(u1, home1, at(0), 'sim');
  const sb1 = resultOf(s1);
  if (!sb1 || sb1.flow?.kpi !== 'review_oldest_queued_min' || sb1.flow.value !== 90 || sb1.flow.target !== 30 || sb1.breached !== true) return fail('U1: the shared door must read REVIEW-LOOP review_oldest_queued_min 90/30 breached', s1);
  if (!sb1.failed.some(f => f.lever === 'review-queued-refire')) return fail('C1: review-queued-refire must fail first (the table names no queued PR)', sb1);
  if (sb1.pulled.length !== 1 || sb1.pulled[0]!.lever !== 'reviewer-swap' || !/terra out/.test(sb1.pulled[0]!.why)) return fail('C1: REVIEW-LOOP must pull reviewer-swap and take terra out', sb1);
  const over1 = readReviewLoopState(home1).overload;
  if (!over1.terra?.swap || over1['claude-acp']) return fail('C1: the review-loop state must hold terra out (swap) and keep claude-acp', over1);
  if (!sb1.pulled[0]!.undo) return fail('C1: the pull must leave its undo snapshot', sb1.pulled[0]);
  const kinds1 = logRows(u1).filter(r => r.lever === 'reviewer-swap').map(r => r.result).join(',');
  if (kinds1 !== 'intent,pulled') return fail('C1: the self-breach log must record intent before pulled', kinds1);
  // the same breach 5 min later: settling — never pulled twice
  const sb1b = resultOf(door(u1, home1, at(5), 'sim'));
  if (!sb1b || sb1b.pulled.some(p => p.lever === 'reviewer-swap') || !sb1b.skipped.some(x => x.lever === 'reviewer-swap' && /settling/.test(x.why))) return fail('C1: a second tick inside the settle window must not pull reviewer-swap again', sb1b);

  // E1: the last reviewer standing is never swapped out
  const u2 = join(ctx.universeRoot, 'last');
  const home2 = seed(u2);
  const sb2 = resultOf(door(u2, home2, at(0), null));
  const over2 = readReviewLoopState(home2).overload;
  const tcRows = readRx(rxPath(u2, 'organ', { organ: 'tc' }, loadElanLedgerPolicy()));
  if (!sb2 || sb2.pulled.length || Object.keys(over2).length || sb2.escalated?.to !== 'TC' || !/last reviewer standing/.test(sb2.escalated.why) || tcRows.length !== 1) {
    return fail('E1: the last reviewer standing must stay (pinned) and the breach must go up to TC with the reason', { sb2, over2, tcRows });
  }

  ctx.recorder.event('review-loop-act-body', { pulled: sb1.pulled[0]!.why, pinned: sb2.escalated.why.slice(0, 200) });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  { id: ID, title: 'REVIEW-LOOP pulls reviewer-swap on its own review-waiting breach through the shared self-breach door, never the last reviewer', run },
];
