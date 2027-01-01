import { createHash } from 'node:crypto';
import { prCellIds } from '../../kit/cell-busy/index.js';
import { readOpenPrSnapshotFile } from '../../kit/gh-governor/open-pr-snapshot.js';
import { gitAt as landedGitAt, savedLandings, type GitRun } from '../../land-graph/landed-local.js';
import { postCheckRepairs, unverifiedLine, writeBudgetStop, type PostCheckRepair, type SavedPostCheck } from '../../land-graph/review-budget.js';
import { authorRatioLine, readAuthorSource, reviewAuthors, type authorSource } from '../../kit/review-mix/author.js';
import { liveGhGovernorPolicy } from '../../kit/gh-governor/index.js';
import { indexPregateReceiptDirs } from '../../kit/receipt/index.js';
import { livePullPolicy, readRoster, rosterRank } from '../../kit/work-pull/index.js';
import { listChecklist } from '../../release-loop/checklist.js';
import { readReviewProof, reviewScenePass } from '../../kit/review-loop/proof.js';
// LOOP-AGENT v3 executor kind `review-loop.observe` — JUD-LOOP-REVIEW (대표 11-30 18:4x «네» · 판정국 루프화 · REVIEW-1 탭 흡수).
//
// S: security-4 PRs wait in the land graph as `review-required` until a PASS/WARN review with no security finding sits on their head;
//    the review was run by hand from the REVIEW-1 / JUD tabs (`eln self review <PR>`) — nobody owned «every waiting PR gets one».
// C: a new supervisor is a plugin — an agent.yaml instance on a shared kind, no agent-specific TS (대표 11-28 08:4x). The reviewer
//    choice already has ONE reader (kit/review-mix · Terra 50 : Claude ACP 50 sticky by PR · blocked half → the other · both → grok
//    under its cap · GLM never) and the slot cap has ONE ledger (ReviewSlotLedger · the guardian's stage-slots review cap #41001).
// A: observe = the land graph's latest `review-required` rows ⊕ this agent's runs (pid alive? · result saved? · log tail) ⊕ free
//    slots → kit/review-loop plan: settle finished runs (triage: security-4 real defects bind → the author via the land graph's
//    security-finding card · everything else is rejected as over-strict with its reason ⊕ edge = FU class, no cell) · start reviews
//    inside the cap with the mix reviewer minus overloaded ones · none left → one 판정국 delta-waiver card to the L0.
//    acts: `review` (slot acquire ⊕ detached `eln self review <PR> --json` with the chosen reviewer's flags) · `settle` (release ⊕
//    verdict row ⊕ triage file the land graph reads — also a same-head result no run of this loop owns and nothing settled yet,
//    REVIEW-LOOP-CLEAR-STALE) · `waiver-card` (one mail to the L0 per PR head).
//
// 세 얼굴: 관측 = <home>/review-loop.json (runs · overload streaks · retries · verdict rows · picks · KPI review_waiting) ⊕
//          <home>/verdicts.jsonl ⊕ the tick report / 판단 근거 = review-mix.yaml ⊕ agent.yaml policies / 수복과 인계 = overload ×2 →
//          the other half · no result in no_result_min → stop that pid · reviewer failures → retry budget then L0 incident.
//          Expiry or a newer same-head train ask resets the budget; <home>/journal records each reset.
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { fleetResult, liveFleetRoom, pressure, reviewFleet } from '../../kit/review-loop/fleet.js';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { BodyEnv } from '../registry.js';
import type { REVIEW_HANDLERS, HandlerTable } from '../registry.js';
import type { ActionResult, AgentBody, BodyCtx, Observation, PlannedAction, Subject } from '../runtime.js';
import type { ElanObservation } from '../../kit/elan-resident/index.js';
import { agentHome } from '../memory.js';
import { appendJournal } from '../journal.js';
import { pn } from '../policy-context.js';
import { ranOutOfTime, type ReviewDecision, type Reviewer } from '../../kit/review-mix/index.js';
import {
  chargeReviewStall, stallBudgetSpent, chargeSameHeadRun, returnUnreadRuns, countsReviewRetry, sameHeadSpent, countsSameHeadRun, failureReasonFromLog, rekeyStaleWaits, onCurrentHeads, lastReviewPlacementFromLog, refusalFromLog, refusalWantsFull, judgeRequestWaits, mergeWaits, trainRequestWaits, overloadedNow, overloadTrial, trialHold, pickReviewer, planReviewTick, withLandedShare, openUnreviewedWaits, proactiveGreenWaits, readReviewLoopState, reviewLoopPolicy, reviewWaitSplit, reviewWaitsFromLedger, runKey, runState, triageReview,
  emptyReviewLoopState, openReviewLoopState, verdictClears, withReviewLoopStateLock, writeReviewLoopState, type ReviewLoopState, type ReviewResultView, type ReviewWait, type RunRow, type RunState, type Step, type VerdictRow,
} from '../../kit/review-loop/index.js';
import {
  decideReviewFromAllocation,
  readLlmAllocationLedger,
} from '../../kit/llm-allocation/index.js';
import { assignReview, projectReviewLedger, readReviewRoundStats, reviewSubject, recordReviewResult, requestReview, startReviewRun } from '../../kit/stage-ledger/review.js';
import { liveReviewIo, runReviewLoopTick } from '../../kit/stage-ledger/review-live.js';
import { loadInterRoundPolicy, triageOver3RoundPr, type RoundTriage } from '../../kit/review-loop/inter-round.js';
import { createReceiptIdentity, loadReceiptIdentityPolicy, sharedIdentityStore } from '../../kit/receipt-identity/index.js';
import { REVIEW_LOOP_MIX_ENV } from '../../agent-substrate/review-placement.js';
import { gitAt } from '../../git-fs/smart-run.js';
import { loadTickBudgetPolicy, readTickProgress, type TickBudgetPolicy } from '../../kit/loop-tick-budget/index.js';
import { budget as tickBudget, withTickBudget, type TickBudget } from '../../kit/tick-clock/index.js';
import { budgetWaits, identityMemo } from './review-loop-budget.js';
import { knobPath, loadElanLedgerPolicy, readKnobs, type KnobRow } from '../../kit/elan-ledger/index.js';
import { cardsRoot } from '../card.js';
import { observeReviewerZeroResults, type ReviewerZeroRouting } from './reviewer-zero-results.js';

import { landTrainQueuePath, parseQueue } from '../../land-graph/train/queue.js';
import { liveGreenDir } from '../../commitment/pregate-receipt-dir.js';
import { seatStateRoot } from '../../loops/trigger-cli.js';
import { greenReceiptIn } from '../../land-graph/train/green-intake.js';

export const REVIEW_LOOP_KIND = 'review-loop.observe';

/** Retry classification shared by the review KPI and the situation ledger reader. */
export function classifyReviewRetry(count: number, lastFailure: string | undefined, trainAskedAt: string | undefined, now: Date, policy: { retryMax: number; retryExpireMin: number }): boolean {
  const failedAt = Date.parse(lastFailure ?? '');
  return count > policy.retryMax && Number.isFinite(failedAt)
    && !(Date.parse(trainAskedAt ?? '') > failedAt)
    && now.getTime() - failedAt < policy.retryExpireMin * 60_000;
}

function reviewTickLimit(env: BodyEnv): { count: number; source: string } {
  const def = parseYaml(readFileSync(join(cardsRoot(), env.card.id, 'agent.yaml'), 'utf8')) as {
    review_tick_actions?: { min?: unknown; max?: unknown };
    phase?: { knobs?: { max_per_tick?: { NORMAL?: unknown } } };
  } | null;
  const { min, max } = def?.review_tick_actions ?? {};
  if (typeof min !== 'number' || typeof max !== 'number'
      || !Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min < 1 || min > max) {
    throw new Error('invalid review_tick_actions range in agent.yaml');
  }
  const clamp = (value: number) => Math.min(max, Math.max(min, Math.floor(value)));
  let ledgerError = '';
  try {
    const row = readKnobs(knobPath(env.stateRoot, 'GUARDIAN', loadElanLedgerPolicy()))
      .reverse()
      .find((r: KnobRow) => r.elan === 'GUARDIAN' && r.knob === 'review-loop.max_per_tick');
    if (row) {
      const value = row.status === 'applied' || row.status === 'kept' ? row.to
        : row.status === 'reverted' || row.status === 'frozen' ? row.from : undefined;
      if (typeof value === 'number' && Number.isFinite(value)) {
        const count = clamp(value);
        return { count, source: `GUARDIAN 원장 ${row.status} ${value}${count === value ? '' : ` → ${count} (범위 ${min}–${max})`}` };
      }
    }
  } catch {
    ledgerError = ' · GUARDIAN 원장 읽기 실패';
  }
  // The phase ledger already sets this number (ACCEL 12 · SURGE 16) and showed it as in force, while the tick stopped at the
  // stage-slots ceiling 8, shared by starts and settles (12-23: about 4 starts a tick with 225 PRs waiting and 9 free slots).
  // An owner may set the number for a while (REVIEW-STARTS). A phase that brakes, one with fewer than NORMAL, keeps its own.
  const { policiesDir, withOpsValues } = require('../../kit/ops-values/reader.js') as typeof import('../../kit/ops-values/reader.js');
  const set = (withOpsValues('review-starts.yaml', parseYaml(readFileSync(join(policiesDir(), 'review-starts.yaml'), 'utf8')), { stateRoot: env.stateRoot }) as { per_round?: unknown } | null)?.per_round;
  const normal = Number(def?.phase?.knobs?.max_per_tick?.NORMAL);
  if (typeof set === 'number' && set > 0 && pn('max_per_tick') >= normal) return { count: clamp(set), source: `ops value per_round ${set}${ledgerError}` };
  return { count: clamp(pn('max_per_tick')), source: `국면 정책 max_per_tick ${pn('max_per_tick')}${ledgerError}` };
}

/** review-order.yaml: how many starts hold one reading after the landing (4 = one in four), and how long one round may ask the land
 *  graph which heads wait for a second reading. It throws when a number is unusable. */
function reviewOrder(): { landedOneIn: number; secondReadingAskMs: number } {
  const { policiesDir } = require('../../kit/ops-values/reader.js') as typeof import('../../kit/ops-values/reader.js');
  const file = parseYaml(readFileSync(join(policiesDir(), 'review-order.yaml'), 'utf8')) as Record<string, unknown> | null;
  const whole = (key: string): number => {
    const n = file?.[key];
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) throw new Error(`review-order.yaml: ${key} is not a whole number from 1`);
    return n;
  };
  return { landedOneIn: whole('landed_one_in'), secondReadingAskMs: whole('second_reading_ask_sec') * 1000 };
}

export interface ReviewLoopDeps {
  reviewerZeroRouting?(now: Date): ReviewerZeroRouting | null;
  fleetRoom?: typeof liveFleetRoom;
  production?(now: number, minutes: number): ReviewProduction | null;
  nowMs?(): number;
  sameIdentity?(pr: number, oldHead: string, newHead: string, verdict?: string, repo?: string): boolean;
  identityKey?(pr: number, head: string, repo?: string): string | null;
  /** The land graph ledger rows (tail is enough · null = unreadable). */
  landRows(): ReadonlyArray<Record<string, unknown>> | null;
  /** P0 cars currently in the land train's queue · null = unreadable. */
  landQueueP0?(): Set<number> | null;
  mustToday?(): Set<number>;
  /** The mix decision for a PR (kit/review-mix liveReviewDecision) — `authorFamilies` = the author's model families (independence ·
   *  JUD-KINGDOM-LOOP-TAKEOVER: the author's family never judges its own PR). */
  decide(pr: number, authorFamilies?: readonly string[]): ReviewDecision;
  /** JUD-KINGDOM-LOOP-TAKEOVER: the judge butler's security-only requests in the review ledger (kit/review-loop judgeRequestWaits) ·
   *  absent = none (old deps). */
  judgeRequests?(): ReviewWait[];
  /** REVIEW-BUDGET-STOPS-ONE-PR: one line · how many landed heads no reviewer has checked yet · null = ledger unreadable. */
  unverified?(gone: readonly string[], now: number, maxMin: number): string | null;
  /** P0 GREEN intake receipts waiting for their first review of this head. */
  p0GreenWaits?(): ReviewWait[];
  directRounds?(now: Date): Promise<number>;
  /** Core findings of post-checks of landed heads (REVIEW-BUDGET) · null = unreadable. */
  landedRepairs?(done: (r: PostCheckRepair) => boolean): readonly PostCheckRepair[] | null;
  /** One repair cell for one landed PR · a string = why not. */
  repairPostCheck?(r: PostCheckRepair): 'added' | 'exists' | { why: string };
  proactiveGreenWaits?(nowMs: number): ReviewWait[];
  /** Which of these GREEN heads wait only for a second reading, as `pr@head` (the land graph's own decision). */
  secondReadings?(green: readonly ReviewWait[], askMs: number): ReadonlySet<string>;
  proactiveStillEligible?(pr: number, head: string, nowMs: number): boolean;
  /** TRAIN-REVIEW-SELF-DISPATCH: the land train's requests in the review ledger (kit/review-loop trainRequestWaits) · absent = none. */
  trainRequests?(nowMs: number, maxAgeMin: number): ReviewWait[];
  /** TRAIN-REVIEW-SELF-DISPATCH: why the review door refuses this head over its round cap with no OP allow-list grant (the door's own
   *  breaker lock names this head ⊕ the PR is not on the OP list) · null = it would run · absent = not read (old deps). */
  overCap?(pr: number, head: string): string | null;
  /** REVIEW-LOOP-HOL-ROUND-CAP: the rework path of an open PR whose head the review door refused over its round cap — one
   *  LAND-REPAIR-<PR> cell on the current board (the land steward's repair-cell door · `checklist add`) · 'exists' = already on the
   *  board · a string = why not (the caller falls back to the L0 line) · absent = no door (old deps). */
  /** One pass of the post-land repair cells (rate-limited by its own policy). */
  repairLanded?(now: Date): void;
  repairCapped?(pr: number, head: string, why: string): 'added' | 'exists' | { why: string };
  /** JUD-KINGDOM-LOOP-TAKEOVER: the PR author's model families (review-mix.yaml independence.author_signals over the head branch ·
   *  commit messages) · [] = no signal (unknown author) · null = the lookup failed → that PR waits for the next tick (fail closed) ·
   *  absent = independence not read (old deps). */
  authorFamilies?(pr: number, head: string, trainRepo?: string, timeoutMs?: number): readonly string[] | null;
  /** Free review slots now (cap − occupied) · null = cap unknown. A tick asks for a read-only count. */
  freeSlots(reclaimStale?: boolean): number | null;
  /** Review bodies the hosts can take now, by the same rule the started review uses to pick its host · 0 = every start would end with
   *  «no host» · null = not limited by hosts (this host runs them itself) or not readable · absent = not read (old deps). */
  hostRoom?(): number | null;
  /** The head each PR has now, read in one call · null = unreadable (the waits keep their heads) · absent = not read (old deps). */
  currentHeads?(prs: readonly number[]): ReadonlyMap<number, string> | null;
  /** Reclaim stuck/orphan review slots (running=0 & free=0 deadlock) returning reclaimed count and updated free slots. */
  reclaimSlots?(activeTokens: ReadonlySet<string>): { readonly reclaimed: number; readonly free: number | null; readonly detail?: string } | null;
  /** The saved completed review of this exact head · null = none yet. */
  result(pr: number, head: string): ReviewResultView | null;
  alive(pid: number): boolean;
  logTail(path: string): string;
  /** Acquire one slot and start the review detached · the slot token and child pid, or why not. */
  start(pr: number, head: string, reviewer: Reviewer, log: string, opts?: { fleetHost?: string; scope?: string; authorFamilies?: readonly string[]; full?: boolean; trainRepo?: string; overloadExcluded?: readonly Reviewer[] }): { ok: true; token: string | null; pid: number } | { ok: false; why: string };
  /** Release a slot (outcome recorded by the ledger). */
  release(token: string | null, outcome: Record<string, unknown>): void;
  /** Keep a running review's slot fresh (the ledger reclaims a holder silent for 15 min). */
  heartbeat(token: string | null): void;
  /** Stop a stalled run (exact pid only). */
  stop(pid: number): boolean;
  /** Write the triage file the land graph reads (a clear triage of a non-PASS/WARN verdict). */
  writeTriage(pr: number, head: string, row: VerdictRow): boolean;
  post(key: string, to: string, body: string, kind: string): number | string | null | false;
}

const repairKey = (r: PostCheckRepair): string => `${r.pr}@${r.head.slice(0, 12)}`;
export function createReviewLoopBody(env: BodyEnv, deps: ReviewLoopDeps = liveReviewLoopDeps(env)): AgentBody {
  const home = agentHome(env.stateRoot, env.card.id);
  const nowMs = deps.nowMs ?? Date.now;
  let fleet: ReturnType<typeof reviewFleet>;
  const scale = () => fleet?.needsAct ? [{ action: 'fleet-scale', target: 'queues', why: fleet.why }] : [];
  let directionsDue = false;
  let owedRepairs: readonly PostCheckRepair[] = [];
  let unreadRepairs: readonly string[] = [];
  const repairSteps = () => owedRepairs.map(r => ({ action: 'landed-repair', target: repairKey(r), why: `#${r.pr} 착지 뒤 확인에 핵심 지적 ${r.findings.length} · 수리 칸 없음` }));
  let hostRoom: number | null = null;
  let actionLimit = 0;
  let attempted = 0;
  let settleAttempted = 0;
  let wall: TickBudget<string[]> = tickBudget('budget_sec', {});
  let phaseMs = { observe: 0, budgetWaits: 0, plan: 0, start: 0, reclaim: 0 };
  let startMin = 0;
  let unusedHosts: string[] = [];
  let started = 0;
  let settleMin = 0;
  let settleRoomMs = 0;
  let settleReserveMs = 0;
  let settleClock: TickBudget | null = null;
  // Dead runs hold review slots, so freeing them never waits for time the brain already spent (settle_reserve_ms).
  const settleBudget = () => wall.hasTime(settleRoomMs) || !settleReserveMs ? wall
    : settleClock ??= tickBudget('budget_sec', { budget_sec: settleReserveMs / 1000 }, { clock: nowMs });
  const checkpointKey = 'review-loop:maintenance';
  const deferredMaintenance = new Set<string>();
  let st: ReviewLoopState = emptyReviewLoopState(); // observe reads the file
  let steps: Step[] = [];
  const capRequests = new Map<string, Extract<Step, { action: 'over-cap-note' }>>();
  const waiverCards = new Map<string, Extract<Step, { action: 'waiver-card' }>>();
  const organReviews = new Map<string, { pr: number; head: string; reviewer: Reviewer; target: string; why: string; scope?: string; trainRepo?: string }>();
  let waits: ReviewWait[] = [];
  /** PRs the judge asked about after their landing. */
  let landedPrs: ReadonlySet<number> = new Set();
  const organSettles = new Map<string, Extract<Step, { action: 'settle' }>>();
  let slotReclaimPlan: PlannedAction | null = null;
  let confirmAuthor: (wait: Pick<ReviewWait, 'pr' | 'head' | 'trainRepo'>, protectedStart: boolean) => readonly string[] | null | undefined = () => undefined;
  let authorFamiliesOf: (wait: Pick<ReviewWait, 'pr' | 'head' | 'trainRepo'>) => readonly string[] | undefined = () => undefined;
  const results = new Map<string, ReviewResultView | null>();
  // REVIEW-LOOP-CLEAR-STALE: a result reader that throws (a corrupt file the reader did not expect) never aborts the tick — the
  // PR×head is held out (neither settled nor reviewed again over it) with the reason in the facts.
  const unreadableResults = new Map<string, string>();
  const resultOf = (pr: number, head: string): ReviewResultView | null => {
    const k = runKey(pr, head);
    if (!results.has(k)) {
      try { results.set(k, deps.result(pr, head)); } catch (e) { results.set(k, null); unreadableResults.set(k, e instanceof Error ? e.message : String(e)); }
    }
    return results.get(k) ?? null;
  };

  const observe = async (ctx: Pick<BodyCtx, 'now'> & Partial<Pick<BodyCtx, 'state'>>): Promise<ElanObservation> => {
    const startedMs = nowMs();
    const roundsTick = runReviewLoopTick(env.stateRoot, ctx.now);
    // POST-LAND-FAIL-OPENS-REPAIR: first and on every tick, also when nothing waits for a review. Its own state file says when it could not.
    try { deps.repairLanded?.(ctx.now); } catch (e) { console.error(`post-land repair cells: ${String(e).slice(0, 200)}`); }
    steps = [];
    fleet = undefined;
    directionsDue = false;
    slotReclaimPlan = null;
    const limit = reviewTickLimit(env);
    actionLimit = limit.count;
    attempted = 0;
    settleAttempted = 0;
    phaseMs = { observe: 0, budgetWaits: 0, plan: 0, start: 0, reclaim: 0 };
    unusedHosts = [];
    started = 0;
    deferredMaintenance.clear();
    let tickPolicy: TickBudgetPolicy;
    try { tickPolicy = loadTickBudgetPolicy(env.card.id); }
    catch (e) {
      const unreadable = `틱 예산 정책 읽기 실패 — 다음 틱으로 이월 (${String(e).slice(0, 80)})`;
      phaseMs.observe = nowMs() - startedMs;
      return { kpi: null, subjects: [], facts: [unreadable], unreadable, phaseMs };
    }
    wall = tickBudget('budget_sec', { budget_sec: tickPolicy.budgetMs / 1000 }, {
      clock: nowMs, startedMs,
      load: () => ctx.state?.marks?.[checkpointKey]?.split('\n'),
      save: keys => {
        if (!ctx.state) return;
        if (keys.length) (ctx.state.marks ??= {})[checkpointKey] = keys.join('\n');
        else if (ctx.state.marks) delete ctx.state.marks[checkpointKey];
      },
    });
    startMin = Math.min(actionLimit, tickPolicy.startMinPerTick ?? 0);
    settleMin = tickPolicy.settleMinPerTick ?? 0;
    settleRoomMs = tickPolicy.settleMinRemainingMs ?? 0;
    settleReserveMs = tickPolicy.settleReserveMs ?? 0;
    settleClock = null;
    const startReserveMs = tickPolicy.startReserveMs ?? 0;
    const preStart = wall.slice(Infinity, startReserveMs);
    const policy = reviewLoopPolicy(pn);
    // LOOP-TICK-BUDGET-INCREMENTAL: identity facts come from the memo (measured inside the tick budget · see review-loop-budget.ts)
    const tickId = ctx.now.toISOString();
    const previousTickId = readTickProgress(join(home, 'tick-progress.json'))?.tickId;
    const memo = identityMemo(join(home, 'identity-memo.json'), deps, {
      ttlMs: pn('identity_memo_ttl_min') * 60_000, missTtlMs: pn('identity_memo_miss_ttl_min') * 60_000,
      now: nowMs, tickId, ...(previousTickId === undefined ? {} : { previousTickId }),
    });
    const ids = memo.cached;
    st = openReviewLoopState(home, ctx.now.getTime()); results.clear(); unreadableResults.clear(); capRequests.clear(); waiverCards.clear(); organReviews.clear(); organSettles.clear();
    let reviewerZeroFacts: string[] = [];
    let rows: ReturnType<ReviewLoopDeps['landRows']>;
    try { rows = deps.landRows(); } catch { rows = null; }
    // JUD-KINGDOM-LOOP-TAKEOVER: the judge butler's security-only requests (landed heads · scope security-4) join the same queue —
    // read on their own: a land-ledger outage does not stop security judgments already in the review ledger
    let judgeWaits: ReviewWait[] = [];
    try { judgeWaits = deps.judgeRequests?.() ?? []; } catch { judgeWaits = []; }
    // TRAIN-REVIEW-SELF-DISPATCH: the land train's held security-4 heads (review ledger · via land-train) join the same queue
    let trainWaits: ReviewWait[] = [];
    try { trainWaits = deps.trainRequests?.(ctx.now.getTime(), policy.trainRequestMaxAgeMin) ?? []; } catch { trainWaits = []; }
    let p0Waits: ReviewWait[] = [];
    try { p0Waits = deps.p0GreenWaits?.() ?? []; } catch { p0Waits = []; }
    let green: ReviewWait[] = [];
    let greenError: string | undefined;
    try { green = deps.proactiveGreenWaits?.(ctx.now.getTime()) ?? []; }
    catch (error) { greenError = String(error); }
    const unverified = deps.unverified ? [deps.unverified(st.askedHeadGone ?? [], ctx.now.getTime(), pn('landed_unverified_max_min')) ?? '착지 뒤 확인 안 됨: 원장을 읽지 못함'] : [];
    // Repairs do not need the land ledger, so its outage does not hold them.
    const found = deps.repairPostCheck ? deps.landedRepairs?.(r => !!st.repairAsked?.includes(repairKey(r))) ?? [] : [];
    owedRepairs = found.filter(r => r.findings.length);
    unreadRepairs = found.filter(r => !r.findings.length).map(r => `#${r.pr}`);
    if (!rows && !judgeWaits.length && !trainWaits.length && !p0Waits.length && !green.length && !owedRepairs.length) {
      if (deps.fleetRoom) fleet = reviewFleet(env.stateRoot, ctx.now.getTime(), null, 0, deps.fleetRoom);
      phaseMs.observe = nowMs() - startedMs;
      return { phaseMs, kpi: null, subjects: [], facts: ['착지 그래프 원장을 읽지 못했다 — review-required 목록 없음', ...unverified, ...(unreadRepairs.length ? [`착지 뒤 확인: 읽지 못한 리뷰 ${unreadRepairs.join(' ')} · 다시 읽는다`] : []), ...(greenError ? [greenError] : [])], unreadable: 'land-graph ledger unreadable (src/loop-agent/v3/review-loop-kind.ts observe)' };
    }
    // REVIEW-CAP-ZERO-1209 E3: a wait still on a head a stale-head run moved past is keyed by the PR's current head
    // REVIEW-POOL-NO-VERDICT (12-13 measured: #45628 — the land train kept asking for d5d6 after a stale-head run had seen the PR at
    //   f9e6 · only the land-graph waits were re-keyed, so the train ask was dispatched every tick: 77 terra runs on one head in 24h)
    //   → every wait source is re-keyed by the same map.
    // REVIEW-WAIT-FOR-HOST-ROOM: the map above learns of a push only from a run that was already wasted on the old head.
    const landRowWaits = rows ? reviewWaitsFromLedger(rows as Parameters<typeof reviewWaitsFromLedger>[0]) : [];
    const waitingPrs = [...new Set([...landRowWaits, ...judgeWaits, ...trainWaits, ...p0Waits, ...green].filter(w => !w.trainRepo).map(w => w.pr))];
    let heads: ReadonlyMap<number, string> | null = null;
    if (waitingPrs.length) try { heads = deps.currentHeads?.(waitingPrs) ?? null; } catch { /* the waits keep their heads */ }
    const onItsHead = (w: ReviewWait) => !!w.trainRepo || (heads?.get(w.pr) ?? w.head).startsWith(w.head);
    const rekeyed = rekeyStaleWaits(landRowWaits, st.headNow);
    const landWaits = onCurrentHeads(rekeyed.waits, heads);
    // A judgment of a landed PR stays on the landed head, whatever head the PR branch has now. Any other judge wait may be settled by a
    // review that already exists for the new head; it never starts one there. A GREEN ends with its head: the new head needs its own receipt.
    const settledAt = (w: ReviewWait, moved: ReviewWait) => moved.head !== w.head && resultOf(moved.pr, moved.head) !== null;
    const rekeyedJudge = rekeyStaleWaits(judgeWaits, st.headNow); judgeWaits = judgeWaits.map((w, i) => !w.postLand && settledAt(w, rekeyedJudge.waits[i]!) ? rekeyedJudge.waits[i]! : w);
    // This ask's own run found the head replaced: no run can read it any more, so it is not started again until the judge asks for another head.
    judgeWaits = judgeWaits.filter(w => !st.askedHeadGone?.includes(`${w.pr}@${w.head}`) || resultOf(w.pr, w.head) !== null);
    const rekeyedTrain = rekeyStaleWaits(trainWaits, st.headNow); trainWaits = onCurrentHeads(rekeyedTrain.waits, heads);
    const rekeyedP0 = rekeyStaleWaits(p0Waits, st.headNow); p0Waits = p0Waits.filter((w, i) => rekeyedP0.waits[i]!.head === w.head && onItsHead(w));
    const current = rekeyStaleWaits(green, st.headNow);
    if (rows) st.headNow = { ...current.keep, ...rekeyedJudge.keep, ...rekeyedTrain.keep, ...rekeyedP0.keep, ...rekeyed.keep };
    waits = mergeWaits(mergeWaits(mergeWaits(landWaits, judgeWaits, memo.warm.sameIdentity), trainWaits, memo.warm.sameIdentity), p0Waits, memo.warm.sameIdentity);
    (require('../../kit/watchdog-plane/index.js') as typeof import('../../kit/watchdog-plane/index.js'))
      .recordCoreLoopBeatSafe('review-loop', { stateRoot: env.stateRoot, at: ctx.now, saw: waits.length });
    // Never transfer a GREEN to a newer head without its own receipt. Explicit waits win.
    const explicit = new Set(waits.map(w => w.pr));
    waits.push(...green.filter((w, i) => !explicit.has(w.pr) && current.waits[i]?.head === w.head && onItsHead(w) && !resultOf(w.pr, w.head)));
    if (deps.reviewerZeroRouting && rows) {
      try {
        const routing = deps.reviewerZeroRouting(ctx.now);
        const windowMin = pn('reviewer_zero_results_min');
        const workSubjects = new Set([...waits, ...st.runs].map(w => `${w.pr}@${w.head.toLowerCase()}`));
        reviewerZeroFacts = routing
          ? observeReviewerZeroResults({ stateRoot: env.stateRoot, home, now: ctx.now, windowMin, routing, runs: st.runs,
            workSubjects, logTail: deps.logTail, post: (key, message) => deps.post(key, env.card.supervisor, message, 'info') })
          : ['Reviewer zero-results unavailable: routing or policy unreadable'];
      } catch (e) { reviewerZeroFacts = [`Reviewer zero-results unavailable: ${String(e)}`]; }
    } else if (deps.reviewerZeroRouting) reviewerZeroFacts = ['Reviewer zero-results unavailable: review demand unreadable'];
    // Confirm train asks through the ledger too: a busy ledger must leave the request
    // pending, rather than starting work whose lifecycle cannot be recorded.
    const queueFailures = new Map<ReviewWait, string>();
    const rio = liveReviewIo(env.stateRoot);
    if (rio && !st.unreadRunsReturned) {
      const ledger = rio.store.read();
      if (ledger.ok) try {
        const rows = ledger.rows.map(r => ({ at: r.at, ...(r.meta as { pr?: number; head?: string; via?: string; refused?: string; reviewed?: boolean } | undefined) }));
        withReviewLoopStateLock(home, () => {
          const fresh = readReviewLoopState(home);
          returnUnreadRuns(fresh, rows, pn('same_head_run_max'));
          if (!writeReviewLoopState(home, fresh)) return;
          st.headRuns = fresh.headRuns; st.incidents = fresh.incidents; st.unreadRunsReturned = true;
        });
      } catch { /* state busy: the next tick returns them */ }
    }
    for (const w of waits) {
      if (w.proactive || w.postLand) continue;
      try {
        const request = rio && requestReview(rio, { pr: w.pr, head: w.head, actor: env.card.address, via: 'review-loop',
          reason: w.trainAskedAt ? 'train request admission' : p0Waits.includes(w) ? 'P0 GREEN receipt' : 'land-graph review-required' }, ctx.now);
        if (!request?.ok) queueFailures.set(w, request?.reason ?? 'review stage policy unavailable');
      } catch (error) { queueFailures.set(w, String(error)); }
    }
    const runStates = new Map<string, RunState>();
    for (const run of st.runs) {
      const s = runState(run, { alive: run.pid !== null && deps.alive(run.pid), result: resultOf(run.pr, run.head), logTail: deps.logTail(run.log), now: ctx.now, policy });
      runStates.set(runKey(run.pr, run.head), s);
      if (s === 'running' || s === 'stalled') deps.heartbeat(run.token);
    }
    // Include answers observed this tick before planning starts; settlement runs before dispatch.
    const trialState = { ...st, overload: { ...st.overload }, runs: st.runs.filter(r => runStates.get(runKey(r.pr, r.head)) === 'running') };
    for (const run of st.runs) {
      const status = runStates.get(runKey(run.pr, run.head));
      if (status === 'overload') {
        const reviewer = lastReviewPlacementFromLog(deps.logTail(run.log))?.reviewer ?? run.reviewer;
        trialState.overload[reviewer] = { streak: (trialState.overload[reviewer]?.streak ?? 0) + 1, lastAt: ctx.now.toISOString() };
      }
      if (status === 'done') {
        const reviewer = resultOf(run.pr, run.head)?.reviewer || run.reviewer;
        trialState.overload[reviewer] = { streak: 0, lastAt: ctx.now.toISOString() };
      }
    }
    const overloaded = new Set<Reviewer>();
    const exclusions = (decision: ReviewDecision) => {
      const out = overloadedNow(st, policy, ctx.now, decision);
      for (const reviewer of out) overloaded.add(reviewer);
      return out;
    };
    const minutes = Math.max(1, Math.min(60, Math.floor(pn('production_window_min'))));
    const production = deps.production?.(ctx.now.getTime(), minutes);
    const breach = production?.review_production_zero
      ? `Review production zero · pregate supply depleted · 0 results/h and 0 GREEN receipts/h over ${minutes} min` : undefined;
    const free = deps.freeSlots(false);
    for (const w of waits) resultOf(w.pr, w.head);
    // REVIEW-WAIT-FOR-HOST-ROOM (12-22 measured: 201 of 295 runs in 24 h ended «no host» and the same heads started again next tick):
    // a slot ticket is this loop's own count · the body also needs a host. No host room → the waits stay, nothing starts or is charged.
    hostRoom = null;
    if (free && waits.some(w => resultOf(w.pr, w.head) === null)) try { hostRoom = deps.hostRoom?.() ?? null; } catch { /* the started run decides */ }
    const startable = free === null ? null : Math.min(free, hostRoom ?? free);
    const badResult = waits.filter(w => unreadableResults.has(runKey(w.pr, w.head)));
    // Author independence gates new starts. Adopting an existing result needs no author lookup.
    const needsAuthor = (w: ReviewWait) => Boolean(deps.authorFamilies) && !badResult.includes(w) && (w.unknownReread === true || resultOf(w.pr, w.head) === null);
    const p0First = Boolean(pn('priority_p0_first'));
    const trainFirst = Boolean(pn('priority_train_asks_first'));
    const p0 = p0First ? deps.landQueueP0?.() ?? null : null;
    const queueUnreadable = p0First && p0 === null;
    let mustToday = new Set<number>();
    try { mustToday = deps.mustToday?.() ?? mustToday; } catch { /* missing board facts leave the normal order intact */ }
    // Measure missing identity and author facts inside the YAML budget, in the order in which the reviews start.
    // A wait that has not been measured yet is deferred and still counts as waiting.
    const trainAskedKeys = new Set(trainWaits.map(w => `${w.pr}@${w.head}`));
    landedPrs = new Set(judgeWaits.filter(w => w.postLand).map(w => w.pr));
    let oneIn: number | null = null; let askMs = 0; let orderError: string | undefined;
    try { ({ landedOneIn: oneIn, secondReadingAskMs: askMs } = reviewOrder()); }
    catch (e) { orderError = `Review order policy unreadable, no share for landed PRs: ${String(e).slice(0, 120)}`; }
    let secondReading: ReadonlySet<string> = new Set();
    try { secondReading = deps.secondReadings?.(green.filter(w => !w.noReceipt), askMs) ?? secondReading; }
    catch (e) { orderError ??= `Second readings unreadable, they wait among the other GREEN heads: ${String(e).slice(0, 120)}`; }
    const lastLanded = st.picks.map(p => p.postLand === true).lastIndexOf(true);
    const order = { p0, mustToday, trainAsked: trainAskedKeys, secondReading, landed: landedPrs, oneIn, startsSince: st.picks.length - 1 - lastLanded,
      green: new Set([...p0Waits, ...green.filter(w => !w.noReceipt)].map(w => `${w.pr}@${w.head}`)) };
    const measureAt = new Map([...withLandedShare(waits, order)].map((w, at) => [w, at] as const));
    const budgetStarted = nowMs();
    phaseMs.observe = budgetStarted - startedMs;
    const budget = await withTickBudget(preStart, () => budgetWaits({
      home, agent: env.card.id, waits, st, memo, now: nowMs, startedMs: budgetStarted, tickId, needsAuthor, allowColdAuthor: true,
      policy: { ...tickPolicy, budgetMs: preStart.timeoutMs() },
      rank: w => measureAt.get(w)!,
    }));
    try { memo.save(); } catch { /* the next tick measures again */ }
    const plannedAt = nowMs();
    phaseMs.budgetWaits = plannedAt - budgetStarted;
    const families = (w: Pick<ReviewWait, 'pr' | 'head' | 'trainRepo'>) => deps.authorFamilies ? memo.families(w, plannedAt) ?? undefined : undefined;
    const unread = budget.ready.filter(w => needsAuthor(w) && memo.families(w, plannedAt) === null);
    const deferredWaits = budget.deferred.filter(w => !badResult.includes(w));
    // Read room once. A refused lease can occupy every slot in the prefix chosen by
    // requestReviewBodies, even when another host has room further down the list.
    const recent = st.fleetRefusals?.filter(r => r.until > ctx.now.getTime()) ?? [];
    const refusedHosts = (w: { pr: number; head: string }) =>
      new Set(recent.filter(r => r.pr === w.pr && r.head === w.head).map(r => r.host));
    let snapshot: ReturnType<typeof liveFleetRoom> | undefined;
    let roomError: unknown;
    if (recent.length && deps.fleetRoom) {
      try { snapshot = deps.fleetRoom(env.stateRoot, ctx.now.getTime()); }
      catch (error) { roomError = error; }
    }
    const cooling = new Set<ReviewWait>();
    const eligible = budget.ready.filter(w => {
      if (unread.includes(w) || badResult.includes(w)) return false;
      if (!w.scope && recent.length && !resultOf(w.pr, w.head)) {
        const excluded = refusedHosts(w);
        if (excluded.size && !snapshot?.review.some(h => !excluded.has(h))) {
          cooling.add(w);
          deferredWaits.push(w);
          return false;
        }
      }
      if (!queueFailures.has(w)) return true;
      deferredWaits.push(w);
      return false;
    });
    // Backlog is known only after the observation slice expires. Keep the notification inside the full tick.
    if (budget.backPressure && wall.hasTime()) {
      try { deps.post(`${env.card.id}:back-pressure:${new Date().toISOString().slice(0, 13)}`, 'COS', budget.backPressure, 'info'); } catch { /* the facts line still says it */ }
    }
    // REVIEW-BUDGET-STOPS-ONE-PR: a PR held at its round cap is not reviewed again by itself, so the held list is never left unseen:
    // OP gets one line a day with its numbers. Only a new PR-own diff or a person's ruling moves a held PR.
    const cappedRows = Object.values(st.capHeld ?? {});
    if (cappedRows.length && wall.hasTime()) {
      const oldest = Math.min(...cappedRows.map(c => Date.parse(c.at)).filter(Number.isFinite));
      const days = Number.isFinite(oldest) ? Math.floor((ctx.now.getTime() - oldest) / 86_400_000) : null; // not-policy: one day in ms
      const line = `리뷰 상한에 걸려 멈춘 PR ${cappedRows.length}건(착지 뒤 점검 ${cappedRows.filter(c => c.postCheck).length}건) · 가장 오래된 것 ${days ?? '?'}일 · `
        + '새 PR 고유 diff 나 사람의 판정이 있어야 다시 리뷰된다';
      try { deps.post(`${env.card.id}:capped-daily:${ctx.now.toISOString().slice(0, 10)}`, 'OP', line, 'info'); } catch { /* the facts line still says it */ }
    }
    const planOrder = { ...order, trainAsked: trainFirst && !queueUnreadable ? trainAskedKeys : new Set<string>() };
    const planWaits = [...withLandedShare(eligible, planOrder)];
    const overCapWaits: { pr: number; head: string; why: string }[] = [];
    const blockedWaits: Array<{ pr: number; head: string; trainRepo?: string; why: string }> = [];
    const plan = planReviewTick({ waits: planWaits, order: started => withLandedShare(eligible, planOrder, started), now: ctx.now, state: st, runStates, hasResult: (pr, head) => resultOf(pr, head) !== null, free: startable, sameIdentity: ids.sameIdentity, identityKey: ids.identityKey,
      decide: (pr, wait) => {
        const decision = deps.decide(pr, families(wait));
        const pick = { ...pickReviewer(decision, exclusions(decision)), trial: overloadTrial(trialState, policy, ctx.now, decision) };
        if (!pick.reviewer && !wait.proactive) blockedWaits.push({ pr, head: wait.head, ...(wait.trainRepo ? { trainRepo: wait.trainRepo } : {}), why: pick.line });
        return pick;
      }, policy,
      ...(deps.overCap ? { overCap: (pr: number, head: string) => { try { const why = deps.overCap!(pr, head); if (why) overCapWaits.push({ pr, head, why }); return why; } catch { return null; } } } : {}) });
    if (orderError) plan.lines.push(orderError);
    if (unread.length) plan.lines.push(`작성자 계열 조회 실패 → 이번 틱 보류(독립성 fail closed): ${unread.map(w => `#${w.pr}`).join(' ')}`);
    if (badResult.length) plan.lines.push(`리뷰 결과 읽기 실패 → 정리·재리뷰 보류: ${badResult.map(w => `#${w.pr} @${w.head.slice(0, 12)} (${(unreadableResults.get(runKey(w.pr, w.head)) ?? '').slice(0, 80)})`).join(' · ')}`);
    authorFamiliesOf = families;
    // A cold author is provisionally eligible. Only protected starts can use the dispatch
    // allowance after the wall expires, and all cold lookups share that allowance.
    let authorBudget: TickBudget | undefined;
    confirmAuthor = (wait, protectedStart) => {
      if (!deps.authorFamilies) return undefined;
      const cached = memo.families(wait, plannedAt);
      if (cached !== undefined) return cached;
      authorBudget ??= tickBudget('budget_sec', { budget_sec: startReserveMs / 1000 }, { clock: nowMs });
      const timeout = protectedStart ? authorBudget.timeoutMs() : wall.timeoutMs(authorBudget.timeoutMs());
      if (timeout <= 0) return null;
      memo.warmAuthor(wait, timeout);
      try { memo.save(); } catch { /* the next tick measures again */ }
      return memo.families(wait) ?? null;
    };
    const keyOfWait = (w: { pr: number; head: string; trainRepo?: string }) => runKey(w.pr, w.head, ids.identityKey(w.pr, w.head, w.trainRepo));
    const running = [...runStates.values()].filter(s => s === 'running').length;
    const deadWaits = waits.filter(w => {
      const k = runKey(w.pr, w.head, ids.identityKey(w.pr, w.head, w.trainRepo));
      return classifyReviewRetry(st.retries[k] ?? 0, st.retryFailedAt?.[k], w.trainAskedAt, ctx.now, policy);
    });
    const deadWaiting = deadWaits.filter(w => {
      const k = runKey(w.pr, w.head, ids.identityKey(w.pr, w.head, w.trainRepo));
      return unread.includes(w) || badResult.includes(w) || plan.held.some(h => h.target === k) || overCapWaits.some(x => x.pr === w.pr && x.head === w.head);
    }).length;
    // REVIEW-WAITING-STUCK-SPLIT: a wait held at the same-head run cap cannot be reviewed until a new diff or a human — its own count
    // (review_stuck · incident to the supervisor), not this loop's reviewable demand (a retry-exhausted one is already a dead row).
    // review_stuck = every cap-held wait · the waiting subtraction skips the ones already subtracted as dead rows (once only).
    const stuckWaiting = (plan.stuck ?? []).length;
    const stuckNotDead = (plan.stuck ?? []).filter(s => !deadWaits.some(w => runKey(w.pr, w.head, ids.identityKey(w.pr, w.head, w.trainRepo)) === s.target)).length;
    const baseWaiting = plan.waiting + unread.length + badResult.length + deferredWaits.length - deadWaiting - stuckNotDead;
    const reclaimNeeded = free === 0 && running === 0 && baseWaiting > 0 && Boolean(deps.reclaimSlots);
    const waiting = waits.filter(w => !st.runs.some(r => r.pr === w.pr && r.head === w.head) && !results.get(runKey(w.pr, w.head)));
    if (deps.fleetRoom) {
      const starts = plan.steps.filter(s => s.action === 'review').slice(0, Math.min(actionLimit, startable ?? 0));
      const unscoped = starts.filter(s => !s.scope);
      const room: typeof liveFleetRoom = (root, now) => {
        if (roomError) throw roomError;
        if (!snapshot) return deps.fleetRoom!(root, now);
        const remaining = [...snapshot.review], preferred: string[] = [];
        for (const step of unscoped) {
          const excluded = refusedHosts(step);
          const index = remaining.findIndex(h => !excluded.has(h));
          if (index >= 0) preferred.push(...remaining.splice(index, 1));
        }
        return { ...snapshot, review: [...preferred, ...remaining] };
      };
      if (cooling.size) plan.lines.push('Review fleet placement unavailable: ' + [...cooling].map(w => {
        const failures = recent.filter(r => r.pr === w.pr && r.head === w.head);
        return `#${w.pr} ${failures.map(r => `${r.host}: ${r.terminal ? 'terminal failure' : 'cooling'} (${r.reason ?? 'placement refused'})`).join(', ')}`;
      }).join('; '));
      fleet = reviewFleet(env.stateRoot, ctx.now.getTime(), waiting.filter(w => !w.scope && !cooling.has(w)), blockedWaits.length,
        room, unscoped.length);
      unusedHosts = [...(fleet?.reviewHosts ?? [])];
    }
    if (fleet?.r1) startMin = Math.max(startMin, Math.min(actionLimit - settleMin - 1, fleet.reviewHosts.length));
    const stepLimit = actionLimit - Number(reclaimNeeded);
    // The planner also counts slots a settle would release. Only already available slots can start before maintenance.
    // FU-RECOVERY-98F7731B2FC7D707F353-20: a hot queue starts on fleet bodies only while the fleet has room — with none, the failure
    // is reported by fleet-scale and local free slots still start reviews (holding them all let the wait grow past 100 min).
    let bodies = fleet?.overdue && fleet.reviewHosts.length ? fleet.reviewHosts.length : Infinity;
    const availableStarts = new Set(plan.steps.filter(s => s.action === 'review' && (s.scope || bodies-- > 0)).slice(0, startable ?? 0));
    // Starts and local result settlements have independent, bounded allowances. A result
    // must not consume a dispatch opportunity, nor can it create a new host slot here.
    const reserved: Step[] = [...availableStarts].slice(0, stepLimit);
    const reservedSettles: Step[] = plan.steps.filter(s => s.action === 'settle').slice(0, actionLimit);
    const other: Step[] = plan.steps.filter(s => s.action !== 'review' && s.action !== 'settle')
      .slice(0, Math.max(0, stepLimit - reserved.length));
    const selected = new Set<Step>([...reserved, ...reservedSettles, ...other]);
    const carried = new Set(wall.resumeFrom());
    const selectedSteps = [...selected];
    const maintenance = selectedSteps.filter(s => s.action !== 'review');
    steps = [
      ...selectedSteps.filter(s => s.action === 'review'),
      ...maintenance.filter(s => carried.has(JSON.stringify([s.action, s.target]))),
      ...maintenance.filter(s => !carried.has(JSON.stringify([s.action, s.target]))),
    ];
    const deferredReviews = new Set(plan.steps.filter(s => s.action === 'review' && !selected.has(s)).map(s => s.target));
    const deferredStarts = planWaits.filter(w => deferredReviews.delete(keyOfWait(w)));
    const reviewWaiting = baseWaiting + deferredStarts.length;
    // REVIEW-WAIT-COUNT-MISMATCH: the ONE wait split the guardian's stage signal reads (supply = reviewable · blocked = held by this loop)
    const split = reviewWaitSplit(plan, [...deferredWaits, ...deferredStarts, ...badResult, ...unread]);
    // Read the review ledger once for this turn; unavailable is distinct from an empty ledger.
    const roundsRead = rio?.store.read();
    const roundProjection = roundsRead?.ok ? projectReviewLedger(roundsRead.rows) : null;
    const rounds = roundProjection ? readReviewRoundStats(roundProjection) : null;
    const roundRulings: RoundTriage[] = [];
    let roundRulingsError: string | null = roundProjection ? null : roundsRead?.error ?? 'Review ledger unavailable';
    if (roundProjection && rounds?.over3Prs.length) try {
      const roundPolicy = loadInterRoundPolicy();
      const over3 = new Set(rounds.over3Prs);
      const histories = new Map<number, typeof roundProjection.list[number][]>();
      for (const entry of roundProjection.list) if (over3.has(entry.pr)) {
        const history = histories.get(entry.pr) ?? [];
        history.push(entry); histories.set(entry.pr, history);
      }
      for (const [pr, history] of histories) {
        const entries = history.filter(e => e.reviewed);
        // An unreviewed newer head is a normal next round, not a finding to judge.
        const latest = history.at(-1);
        if (!latest?.reviewed || latest.head !== entries.at(-1)?.head) continue;
        if (!latest.must.length && !latest.edge.length && !latest.securityFindings.length) {
          if (latest.verdict && ['pass', 'warn'].includes(latest.verdict.toLowerCase())) continue;
          roundRulingsError = `Review findings unavailable for PR ${pr}`;
          continue;
        }
        if (entries.some(e => !e.reviewer || !e.verdict || !['pass', 'warn', 'fail'].includes(e.verdict.toLowerCase()))) {
          roundRulingsError = `Review history incomplete for PR ${pr}`;
          continue;
        }
        const result = triageOver3RoundPr({ pr, rounds: entries.map(e => ({
          head: e.head, reviewer: e.reviewer!, verdict: e.verdict!, mustFix: [...new Set([...e.must, ...e.edge, ...e.securityFindings])],
        })), rejected: entries.flatMap(e => e.rejected.map(r => r.text)) }, roundPolicy, ctx.now);
        if (result) roundRulings.push(result);
      }
    } catch (error) { roundRulingsError = String(error); }
    if (roundRulingsError) roundRulings.length = 0;
    const kpi = { ...production, review_round_rulings: !roundProjection || roundRulingsError ? null : roundRulings, review_round_rulings_error: roundRulingsError, review_rounds_per_pr_p50: rounds?.p50 ?? null, review_rounds_per_pr_p90: rounds?.p90 ?? null, review_rounds_per_pr_max: rounds?.max ?? null, review_queue_depth: waiting.length, review_wait_p50_min: pressure(waiting, ctx.now.getTime()), review_waiting: reviewWaiting, review_dead_rows: deadWaiting, review_stuck: stuckWaiting, running, ...(hostRoom === null ? {} : { host_room: hostRoom }), cap: free === null ? null : free + running, at: ctx.now.toISOString(), split };
    // REVIEW-LOOP-OBSERVE-NO-LOST-UPDATE (12-09 measured: observe ran 20–38 min, then wrote back the WHOLE state it read at its start —
    // the runs another tick had recorded in between (10 reviews started 09:36) vanished, their slots stayed held by a dead pid, and
    // nothing could settle or release them). Observe writes only what it decided (KPI · new incidents · retry resets) onto a fresh read.
    // REVIEW-LOOP-STATE-LOCK: the fresh read and the write are one locked read-modify-write shared with every other writer · a retry
    // reset applies only when the counter and failure time are still what the plan saw (compare-and-set — a newer failure survives).
    let applied: typeof plan.retryResets = []; let wrote = false;
    if (preStart.hasTime()) try {
      withReviewLoopStateLock(home, () => {
        const fresh = readReviewLoopState(home);
        // Legacy stall counts have no clock. Start their bounded hold once, under the state lock;
        // preserve counts and never replace a timestamp written by another tick.
        for (const [key, count] of Object.entries(fresh.stalls ?? {})) {
          if (count > 0 && fresh.stallAt?.[key] === undefined) (fresh.stallAt ??= {})[key] = ctx.now.toISOString();
        }
        // A slow observation must not replace a KPI written by a newer observation.
        const priorAt = Date.parse(fresh.kpi?.at ?? '');
        if (rows && (!Number.isFinite(priorAt) || priorAt <= ctx.now.getTime())) fresh.kpi = kpi;
        for (const inc of plan.incidents) { const key = inc.key.replace(/^review-loop:no-result:/u, ''); if (!fresh.incidents.includes(key)) fresh.incidents.push(key); }
        applied = plan.retryResets.filter(r => (fresh.retries[r.target] ?? 0) === r.count && fresh.retryFailedAt?.[r.target] === r.failedAt);
        const resetKeys = new Set(applied.map(reset => reset.target));
        for (const target of resetKeys) {
          delete fresh.retries[target];
          if (fresh.retryFailedAt) delete fresh.retryFailedAt[target];
        }
        fresh.incidents = fresh.incidents.filter(target => !resetKeys.has(target));
        st = fresh;
        wrote = writeReviewLoopState(home, st);
      });
    } catch (error) { plan.lines.unshift(`리뷰 루프 상태 잠금 실패 — 이번 틱 KPI·재시도 초기화 기록 보류 (${String(error).slice(0, 80)})`); }
    if (wrote && applied.length) {
      try { appendJournal(home, applied.map(({ target, count, reason }) => ({
        v: 1, at: ctx.now.toISOString(), agent: env.card.id, status: 'acted',
        action: 'retry-reset', target, what: `${target} 리뷰 재시도 초기화 · ${reason}`, why: reason,
        before: String(count), after: '0', evidence: ['review-loop.json'], undo: null, source: 'tick', by: env.card.address,
      }))); } catch (error) { plan.lines.unshift(`리뷰 재시도 초기화 일지 쓰기 실패 — ${String(error)}`); }
    }
    const subjects: Subject[] = [
      ...roundRulings.map(r => ({ id: `${r.pr}@${r.head}`, kind: 'review-round-ruling', summary: `${r.verdict}: ${r.prescription.actor} · ${r.prescription.door} · due ${r.prescription.due} · verify ${r.prescription.verify}` })),
      ...steps.map(s => ({ id: s.target, kind: s.action, summary: s.why.slice(0, 160) })),
      ...deferredStarts.map(w => ({ id: keyOfWait(w), kind: 'hold', summary: '리뷰 틱 예산 — 다음 틱으로 이월' })),
      ...plan.held.map(h => ({ id: h.target, kind: 'hold', summary: h.why.slice(0, 160) })),
      // A previously noted over-cap wait still counts in the KPI, even though it needs no new action.
      ...overCapWaits.filter(w => !steps.some(s => s.action === 'over-cap-note' && s.pr === w.pr && s.head === w.head))
        .map(w => ({ id: runKey(w.pr, w.head, ids.identityKey(w.pr, w.head, waits.find(x => x.pr === w.pr && x.head === w.head)?.trainRepo)), kind: 'hold', summary: w.why.slice(0, 160) })),
      ...unread.map(w => ({ id: keyOfWait(w), kind: 'hold', summary: `작성자 계열 조회 실패 → 이번 틱 보류` })),
      ...badResult.map(w => ({ id: runKey(w.pr, w.head), kind: 'hold', summary: `리뷰 결과 읽기 실패 → 정리·재리뷰 보류 · ${(unreadableResults.get(runKey(w.pr, w.head)) ?? '').slice(0, 80)}` })),
      ...Array.from(queueFailures, ([w, why]) => ({ id: keyOfWait(w), kind: 'hold', summary: `리뷰 원장 잠금/등록 실패 → 다음 틱 대기 · ${why.slice(0, 80)}` })),
    ];
    const choices: PlannedAction[] = steps.map(s => ({ action: s.action, target: s.target, why: s.why }));
    directionsDue = !!deps.directRounds && existsSync(join(env.stateRoot, 'review-results'));
    if (directionsDue) choices.splice(startMin, 0, direction);
    choices.unshift(...scale(), ...repairSteps());
    const organChoices: PlannedAction[] = [];
    for (const w of overCapWaits) {
      if (steps.some(s => s.action === 'over-cap-note' && s.pr === w.pr && s.head === w.head)) continue;
      const waitRow = waits.find(x => x.pr === w.pr && x.head === w.head);
      const target = runKey(w.pr, w.head, ids.identityKey(w.pr, w.head, waitRow?.trainRepo));
      // A noted head is absent from the rule plan. Keep its explicit permission request
      // executable only for this observation, separate from the once-only breach notice.
      if (!capRequests.has(target)) {
        capRequests.set(target, { action: 'over-cap-note', target, ...w });
        organChoices.push({ action: 'over-cap-note', target, why: w.why });
      }
    }
    // REVIEW-NO-WAIVER-CARD-WHEN-NO-REVIEWER: when no reviewer is available, leave PRs waiting
    // and let fleet-scale recover reviewers instead of emitting waiver-card choices.
    // ELAN-GAP-REVIEW-LOOP-52A7E58EE861CEE0: a settle the rule plan already queued must stay on the closed choice table.
    // Before this, `if (!steps.some(settle))` hid those settles from «고를 수 있는 것» while the rule plan still listed them —
    // the brain saw no settle, named it missing, and the breached KPI never moved.
    for (const s of steps) {
      if (s.action !== 'settle') continue;
      if (organChoices.some(c => c.action === 'settle' && c.target === s.target)) continue;
      organChoices.push({ action: 'settle', target: s.target, why: s.why });
    }
    if (!steps.some(s => s.action === 'settle')) {
      for (const run of st.runs) {
        const state = runStates.get(runKey(run.pr, run.head)) ?? 'running';
        if (state === 'running') continue;
        const target = run.runKey ?? runKey(run.pr, run.head);
        const step: Extract<Step, { action: 'settle' }> = { action: 'settle', target, run, state, why: `${run.reviewer} 리뷰 ${state} 정리` };
        organSettles.set(target, step);
        organChoices.push({ action: 'settle', target, why: step.why });
        if (organSettles.size >= actionLimit) break;
      }
      if (!organSettles.size) {
        for (const w of planWaits) {
          const res = resultOf(w.pr, w.head);
          if (!res) continue;
          const target = keyOfWait(w);
          const step: Extract<Step, { action: 'settle' }> = { action: 'settle', target, adopted: true, pr: w.pr, head: w.head, state: 'done', why: `#${w.pr} @${w.head.slice(0, 12)} 결과 정리 (${res.reviewer || '?'})` };
          organSettles.set(target, step);
          organChoices.push({ action: 'settle', target, why: step.why });
          if (organSettles.size >= actionLimit) break;
        }
      }
    }
    if (hostRoom !== 0 && !steps.some(s => s.action === 'review') && (reviewWaiting > 0 || plan.held.length > 0)) {
      const heldByTarget = new Map(plan.held.map(h => [h.target, h.why] as const));
      // REVIEW-POOL-NO-VERDICT: a key held at the same-head cap is never an organ candidate (only a new diff re-opens it)
      const headRunMax = policy.sameHeadRunMax;
      const candidates = planWaits.filter(w => heldByTarget.has(keyOfWait(w)) && !stallBudgetSpent(st, w.pr, w.head, policy, ctx.now) && !sameHeadSpent(st, keyOfWait(w), headRunMax, ctx.now, policy.retryExpireMin));
      for (const w of candidates.slice(0, actionLimit)) {
        const target = keyOfWait(w);
        const heldWhy = heldByTarget.get(target) ?? (free !== null && free <= 0 ? '빈 슬롯 0' : '대기 리뷰');
        const dec = deps.decide(w.pr, families(w));
        const pick = pickReviewer(dec, exclusions(dec));
        const reviewer = pick.reviewer;
        if (overloadTrial(st, policy, ctx.now, dec)) continue;
        if (!reviewer) continue; // Recovery must honor the same policy and overload exclusions as a normal start.
        const why = `#${w.pr} @${w.head.slice(0, 12)} 리뷰 실행/슬롯·계정 복구 (${heldWhy})`;
        organReviews.set(target, {
          pr: w.pr, head: w.head, reviewer, target, why: heldWhy,
          ...(w.scope ? { scope: w.scope } : {}),
          ...(w.trainRepo ? { trainRepo: w.trainRepo } : {}),
        });
        organChoices.push({ action: 'review', target, why });
      }
    }
    if (free === 0 && reviewWaiting > 0) {
      const actionChoice: PlannedAction = {
        action: 'slot-reclaim',
        target: 'review-acp-slots',
        why: `진행 ${running} · 빈 슬롯 0 · 대기 ${reviewWaiting}건 — 고착·만료 슬롯 회수 후 리뷰 재개`,
      };
      organChoices.push(actionChoice);
      if (reclaimNeeded) slotReclaimPlan = actionChoice;
    }
    // Checkpoints order only still-valid maintenance. The current slot and review ledgers decide what remains safe to run.
    for (const p of [...maintenance, ...(slotReclaimPlan ? [slotReclaimPlan] : [])]) {
      const key = JSON.stringify([p.action, p.target]);
      if (carried.has(key)) deferredMaintenance.add(key);
    }
    wall.checkpoint([...deferredMaintenance]);
    const hasChoice = (action: string) => choices.some(c => c.action === action) || organChoices.some(c => c.action === action);
    const declined: Record<string, string> = {};
    if (!hasChoice('review')) {
      declined.review = free === null
        ? '리뷰 슬롯 cap 을 읽지 못함'
        : free <= 0
          ? `no free review slots (running=${running} · waiting=${reviewWaiting})`
          : hostRoom === 0 ? `no host room for a review body (free slots=${free} · waiting=${reviewWaiting})`
          : !waits.length
            ? 'no review-required waits'
            : plan.held[0]?.why ?? '착수 가능한 대기 PR 없음';
    }
    if (!hasChoice('settle')) {
      declined.settle = running > 0 ? `${running} review(s) still running — no finished run or adoptable result` : '정리할 완료·중단 리뷰 없음';
    }
    if (!hasChoice('slot-reclaim')) {
      declined['slot-reclaim'] = free === null ? 'review slot cap unreadable' : `free slots available (free=${free} · running=${running})`;
    }
    if (!hasChoice('waiver-card')) declined['waiver-card'] = '모든 리뷰어 차단 상태가 아님';
    if (!hasChoice('over-cap-note')) declined['over-cap-note'] = 'r5 상한 초과 PR 없음';
    const elan = {
      demand: reviewWaiting,
      demandLine: `진행 ${running} · 빈 슬롯 ${free ?? '?'} · 대기 ${reviewWaiting}${overCapWaits.length ? ` · 상한 초과 ${overCapWaits.length}` : ''}`,
      choices,
      ...(organChoices.length ? { organChoices } : {}),
      declined,
    };
    const obs: ElanObservation = {
      kpi: !rows || (production === null && !reviewWaiting) ? null : reviewWaiting, subjects, elan, phaseMs,
      ...(breach ? { kpiBreach: breach } : {}),
      facts: [
        ...(!rows ? ['land-graph ledger unreadable — independent requests continue'] : []),
        `review-required ${waits.length}${waits.some(w => w.scope) ? ` (판정 집사 보안 판정 ${waits.filter(w => w.scope).length})` : ''}${trainWaits.length ? ` (착지 열차 요청 ${trainWaits.length})` : ''} · 진행 ${running} · 빈 슬롯 ${free ?? '모름'}${hostRoom === null ? '' : ` · 호스트 자리 ${hostRoom}`} · 대기 ${reviewWaiting}${stuckWaiting ? ` · 새 diff·사람 대기 ${stuckWaiting}` : ''} · 재시도 소진 ${deadWaiting}${overloaded.size ? ` · 과부하 제외 ${[...overloaded].join(',')}` : ''}`,
        roundsTick.ok
          ? `Review rounds per PR: p50 ${roundsTick.kpi.p50 ?? 'unknown'} · p90 ${roundsTick.kpi.p90 ?? 'unknown'} · max ${roundsTick.kpi.max ?? 'unknown'} · over three ${roundsTick.kpi.over3Prs.length} · decisions ${roundsTick.decisions.length}`
          : `Review round KPI unavailable: ${roundsTick.error}`,
        ...(roundRulingsError ? [`Review round ruling unavailable: ${roundRulingsError}`] : []),
        ...reviewerZeroFacts,
        ...(breach ? [breach] : production === null ? ['Review production unavailable · check review-results and pregate GREEN access'] : []),
        ...(greenError ? [`GREEN 선제 요청 보류 · 다음 틱 재시도: ${greenError}`] : []),
        ...(green.length ? [`GREEN 선제 후보 ${waits.filter(w => w.proactive && !w.noReceipt).length} · 요청 없던 열린 PR ${waits.filter(w => w.noReceipt).length} · 슬롯·리뷰어 확인 후 요청`] : []),
        ...Array.from(queueFailures, ([w, why]) => `#${w.pr} 리뷰 큐 등록 실패 · 다음 틱 재시도: ${why.slice(0, 160)}`).slice(0, 3),
        budget.line,
        ...unverified,
        ...(owedRepairs.length ? [`착지 뒤 확인에 핵심 지적이 남아 수리 칸을 기다리는 PR ${owedRepairs.length}`] : []),
        ...(unreadRepairs.length ? [`착지 뒤 리뷰 파일을 읽지 못해 수리 칸을 미룬 PR ${unreadRepairs.length} (${unreadRepairs.slice(0, 10).join(' ')})`] : []),
        `틱 행동 상한 ${actionLimit} (${limit.source}) · 예산 이월 ${plan.steps.length - steps.length}`,
        ...(budget.backPressure ? [budget.backPressure] : []),
        ...(queueUnreadable ? ['착지 열차 큐를 읽지 못했다 — 이번 틱은 기존 리뷰 대기 순서를 사용'] : []),
        ...(deps.authorFamilies ? [authorRatioLine(planWaits.filter(needsAuthor).map(families))] : []),
        ...plan.lines.slice(0, 8),
      ],
      ...(plan.incidents.length ? { incidents: plan.incidents.map(x => ({ key: x.key, owner: env.card.supervisor, detail: x.detail, severity: 'P2', refs: [x.key] })) } : {}),
    };
    phaseMs.plan = nowMs() - plannedAt;
    return obs;
  };

  const direction = { action: 'review-direction', target: 'open', why: 'Check open review rounds and retry queued decisions' };
  const plan: AgentBody['plan'] = (): PlannedAction[] => [
    ...scale(),
    ...repairSteps(),
    ...steps.slice(0, startMin).map(s => ({ action: s.action, target: s.target, why: s.why })),
    ...(directionsDue ? [direction] : []),
    ...steps.slice(startMin).map(s => ({ action: s.action, target: s.target, why: s.why })),
    ...(slotReclaimPlan ? [slotReclaimPlan] : []),
  ];
  const stepOf = <A extends Step['action']>(action: A, target: string): Extract<Step, { action: A }> | undefined =>
    steps.find(s => s.action === action && s.target === target) as Extract<Step, { action: A }> | undefined;

  /** A completed review of pr@head → verdict row ⊕ settle record ⊕ triage file (clear triage of a non-PASS/WARN verdict) ⊕ the ONE
   *  review stage ledger. Mutates `st` (the caller writes it). `fallbackReviewer` = the run's reviewer when the result names none. */
  const settleDone = (pr: number, head: string, res: ReviewResultView, fallbackReviewer: string, at: string, now: Date, target: string): string => {
    const t = triageReview(res, reviewScenePass(pr, head));
    const row: VerdictRow = { at, pr, head, reviewer: res.reviewer || fallbackReviewer, verdict: res.verdict, disposition: t.disposition, must: t.must, edge: t.edge, rejected: t.rejected };
    st.settled[target] = row;
    appendVerdict(home, row);
    const wrote = t.disposition === 'clear' && !verdictClears(res.verdict) ? deps.writeTriage(pr, head, row) : null;
    // REVIEW-STAGE-ONE-LEDGER: record completed result in the ONE review stage ledger.
    try {
      const rio = liveReviewIo(env.stateRoot);
      if (rio) {
        recordReviewResult(rio, {
          pr, head, actor: env.card.address, via: 'review-loop', reviewer: row.reviewer,
          reviewed: true, verdict: res.verdict, disposition: t.disposition, must: t.must, edge: t.edge,
          rejected: t.rejected,
          ...(res.securityReviewed || res.security.length ? { securityFindings: res.security } : {}),
          ...readReviewProof({ ...res }),
          ...(res.fallback ? { reason: `fallback: ${res.fallback}` } : {}),
        }, now);
      }
    } catch { /* fail-soft */ }
    if (res.findings) {
      const pending = t.pendingScenes?.length ? ` · 작성자 scene 대기 ${t.pendingScenes.join(', ')}` : '';
      return `#${pr} ${res.verdict} → ${t.disposition === 'clear' ? '코어 종료' : '코어 확인 대기'}${pending}`;
    }
    return `#${pr} ${res.verdict} by ${row.reviewer || '?'} → ${t.disposition === 'clear' ? `종료(보안 지적 없음${t.rejected.length ? ` · 리젝 ${t.rejected.length}` : ''}${t.edge.length ? ` · 엣지 scene ${t.edge.length}` : ''}${wrote === null ? '' : wrote ? ' · 판정 파일' : ' · 판정 파일 실패'})` : `필수 ${t.must.length} → 작성자(착지 그래프 security-finding 카드)`}`;
  };

  // REVIEW-LOOP-STATE-LOCK: each act's read-modify-write of review-loop.json runs inside the one state lock (kit/review-loop).
  const locked = (fn: () => ActionResult, settle = false): ActionResult => {
    try { return withReviewLoopStateLock(home, fn, settle ? { waitMs: 0 } : undefined); }
    catch (e) {
      if (String(e).includes('state lock busy')) return { ok: false, ...(settle ? { deferred: true } : {}), line: '리뷰 루프 상태 잠금 대기 초과 — 다음 틱' };
      throw e;
    }
  };
  // Called under the state lock. A successful signal alone does not free a slot.
  const finishStall = (run: RunRow, at: string): boolean => {
    if (run.pid !== null && deps.alive(run.pid) && (!deps.stop(run.pid) || deps.alive(run.pid))) {
      run.stopPending = true;
      deps.heartbeat(run.token);
      return false;
    }
    chargeReviewStall(st, run, at);
    // The identity key is still PR-scoped (`<pr>@id:<identity>`), so it preserves legacy state without holding another PR.
    chargeSameHeadRun(st, run.runKey ?? runKey(run.pr, run.head), at, reviewLoopPolicy(pn).sameHeadRunMax);
    return true;
  };
  const actions: HandlerTable<typeof REVIEW_HANDLERS> = {
    'fleet-scale': {
      describe: 'Dispatch eligible judge evidence and report unavailable fleet capacity',
      async run(target) {
        if (!fleet || target !== 'queues') return { ok: false, line: 'No fleet demand' };
        return { ok: true, line: fleet.why + ', judge goals launched ' + await fleet.act() };
      },
    },
    'review-direction': {
      describe: 'Decide open review rounds and follow up stalled repairs',
      async run(target, ctx) {
        if (!deps.directRounds || target !== direction.target) return { ok: false, line: 'No open review snapshot' };
        return { ok: true, line: `Review direction rows written: ${await deps.directRounds(ctx.now)}` };
      },
    },
    review: {
      describe: '리뷰 슬롯 하나를 잡고 혼합 정책이 고른 리뷰어로 `eln self review <PR> --json` 을 띄운다(분리 실행 · 결과 = review-results/pr-<PR>-<head12>.json · 착지 그래프가 읽는다 · 슬롯/계정 막힘 시 스톨 반납 및 복구 요청)',
      run: (target, ctx): ActionResult => {
        const s = stepOf('review', target);
        const cand = s ?? organReviews.get(target);
        if (!cand) return { ok: false, line: `${target}: 방금 판정의 리뷰가 아니다` };
        const limits = reviewLoopPolicy(pn);
        const knownFamilies = authorFamiliesOf(cand);
        const fams = confirmAuthor(cand, Boolean(s) && started < startMin);
        if (fams === null) return { ok: false, deferred: true, line: `#${cand.pr} 작성자 계열 미확인 — 다음 틱` };
        const proactive = waits.some(w => w.proactive && w.pr === cand.pr && w.head === cand.head);
        const initialReviewer = !proactive && knownFamilies === undefined && fams !== undefined
          ? ((decision) => pickReviewer(decision, overloadedNow(readReviewLoopState(home), limits, ctx.now, decision)).reviewer)(deps.decide(cand.pr, fams))
          : cand.reviewer;
        if (!initialReviewer) return { ok: false, deferred: true, line: `#${cand.pr} 독립 리뷰어 없음 — 다음 틱` };
        let reviewer = initialReviewer;
        const at = ctx.now.toISOString();
        let freed = 0;
        // Both planned and recovery starts reserve the key through spawn and publication.
        // A crossed tick can finish a stall or take the key during author confirmation.
        let dispatch: { held: string } | { r: { ok: true; token: string | null; pid: number }; attempt: number } | null;
        try { dispatch = withReviewLoopStateLock(home, () => {
          st = readReviewLoopState(home);
          if (!s) {
            const keep: RunRow[] = [];
            let pending = false;
            for (const r of st.runs) {
              const rs = runState(r, { alive: r.pid !== null && deps.alive(r.pid), result: resultOf(r.pr, r.head), logTail: deps.logTail(r.log), now: ctx.now, policy: limits });
              if (rs === 'running') { keep.push(r); continue; }
              if (rs === 'stalled' && !finishStall(r, at)) {
                pending = true;
                keep.push(r);
                continue;
              }
              deps.release(r.token, { by: `loop:${env.card.id}`, state: rs, reviewer: r.reviewer });
              freed++;
            }
            if (freed || pending) { st.runs = keep; writeReviewLoopState(home, st); }
          }
          const trial = overloadTrial(st, limits, ctx.now, deps.decide(cand.pr, fams));
          const trialReason = trialHold(trial);
          if (trialReason) return { held: `#${cand.pr} review waiting: all reviewers overloaded; trial ${trialReason}` };
          if (stallBudgetSpent(st, cand.pr, cand.head, limits, ctx.now)) {
            return { held: `#${cand.pr} review held at the stall limit for this head` };
          }
          if (sameHeadSpent(st, target, limits.sameHeadRunMax, ctx.now, limits.retryExpireMin)) {
            return { held: `#${cand.pr} @${cand.head.slice(0, 12)} 리뷰 시작 안 함 — 같은 head 결과 없는 실행 상한 · 새 diff 전까지 0` };
          }
          if (st.runs.some(r => r.runKey === target || (r.pr === cand.pr && r.head === cand.head))) {
            return { held: `${target} 이미 리뷰 진행 중` };
          }
          // Another hand finished this head after the tick had read «no result»: its verdict is settled next tick, not asked for again.
          const reread = waits.some(w => w.pr === cand.pr && w.head === cand.head && w.unknownReread);
          if (reread && (st.unknownRereads?.[target] ?? 0) > 0) return { held: `#${cand.pr} re-read already dispatched for this diff` };
          const priorResultVersion = reread ? resultOf(cand.pr, cand.head)?.resultVersion : undefined;
          if (reread && !priorResultVersion) return { held: `#${cand.pr} previous result version unavailable` };
          const seen = runKey(cand.pr, cand.head);
          if (!cand.scope && results.get(seen) === null) {
            let late: ReviewResultView | null = null;
            try { late = deps.result(cand.pr, cand.head); } catch { /* the settle path names an unreadable file */ }
            if (late) return { held: `#${cand.pr} @${cand.head.slice(0, 12)} 리뷰 시작 안 함 — 이 틱 도중에 결과가 나왔다 (${late.verdict})` };
          }
          if (!s && (deps.freeSlots(false) ?? 0) <= 0) return null;
          if (proactive) {
            if (deps.proactiveStillEligible && !deps.proactiveStillEligible(cand.pr, cand.head, nowMs()))
              return { held: `#${cand.pr} GREEN snapshot changed or stale — next tick` };
            // An earlier start in this batch may have consumed the last pace allowance.
            const decision = deps.decide(cand.pr, fams);
            const pick = pickReviewer(decision, overloadedNow(st, limits, ctx.now, decision));
            if (!pick.reviewer) return { held: `#${cand.pr} GREEN review deferred until a reviewer is available` };
            reviewer = pick.reviewer;
            if ((deps.freeSlots(false) ?? 0) <= 0) return { held: 'GREEN review slot unavailable' };
            const rio = liveReviewIo(env.stateRoot);
            const ask = rio && requestReview(rio, { pr: cand.pr, head: cand.head, actor: env.card.address,
              via: 'review-loop', reason: waits.some(w => w.noReceipt && w.pr === cand.pr && w.head === cand.head) ? 'open PR without a review' : 'proactive GREEN receipt' }, ctx.now);
            if (!ask?.ok) return { held: ask?.reason ?? 'review stage policy unavailable' };
            if (ask.deduped && (ask.entry.reviewed || ['running', 'assigned', 'consumed'].includes(ask.entry.state)))
              return { held: `#${cand.pr} review already ${ask.entry.state}` };
          }
          if (hostRoom !== null && hostRoom <= 0) return { held: `#${cand.pr} 리뷰 시작 안 함 — 호스트 자리 0 (다음 틱)` };
          mkdirSync(join(home, 'runs'), { recursive: true });
          const log = join(home, 'runs', `${target.replace('@', '-')}-${ctx.now.getTime()}.log`);
          const full = (st.fullNext ?? []).includes(target);
          // Recheck under the state lock, including starts requested outside the normal plan.
          const excluded = new Set(st.fleetRefusals?.filter(row => row.pr === cand.pr && row.head === cand.head
            && row.until > ctx.now.getTime()).map(row => row.host));
          const fleetHost = !cand.scope ? unusedHosts.find(host => !excluded.has(host)) : undefined;
          if (!cand.scope && excluded.size && !fleetHost) return { held: 'Review fleet placement cooling for #' + cand.pr };
          if (!cand.scope && fleet?.overdue && fleet.reviewHosts.length && !fleetHost) return { held: 'Fleet capacity exhausted' };
          // Train asks already exist in the review ledger. Do not start a body
          // when that ledger cannot be locked or read: its request must remain
          // requested and visible for the next tick.
          const stage = liveReviewIo(env.stateRoot);
          if (!stage) return { held: `#${cand.pr} 리뷰 원장 정책 없음 — 다음 틱` };
          const admission = stage.store.withLock<{ held: string } | { run: ReturnType<ReviewLoopDeps['start']> }>(() => {
            const read = stage.store.read();
            if (!read.ok) return { held: `#${cand.pr} 리뷰 원장 읽기 실패 — 다음 틱: ${read.error ?? 'unreadable'}` } as const;
            const overloadExcluded = Object.entries(st.overload).filter(([, row]) => row.headKey === runKey(cand.pr, cand.head)
              && (row.headStreak ?? 0) >= limits.overloadStreakMax
              && ctx.now.getTime() - Date.parse(row.lastAt) < limits.overloadCoolMin * 60_000).map(([r]) => r);
            return { run: deps.start(cand.pr, cand.head, reviewer, log, { fleetHost, overloadExcluded, ...(cand.trainRepo ? { trainRepo: cand.trainRepo } : {}), ...(cand.scope ? { scope: cand.scope } : {}), ...(fams !== undefined ? { authorFamilies: fams } : {}), ...(full ? { full: true } : {}) }) } as const;
          }, () => ({ held: `#${cand.pr} 리뷰 원장 잠금 실패 — 다음 틱` } as const));
          if ('held' in admission) return admission;
          const r = admission.run;
          if (!r.ok) return s ? { held: `#${cand.pr} 리뷰 시작 안 함 — ${r.why} (다음 틱)` } : null;
          if (!s) {
            delete st.retries[target];
            if (st.retryFailedAt) delete st.retryFailedAt[target];
          }
          const attempt = (st.retryFailedAt?.[target] ? st.retries[target] ?? 0 : 0) + 1;
          if (hostRoom !== null) hostRoom -= 1;
          if (fleetHost) unusedHosts.splice(unusedHosts.indexOf(fleetHost), 1);
          if (reread) (st.unknownRereads ??= {})[target] = 1;
          st.runs.push({ ...(priorResultVersion ? { priorResultVersion } : {}), ...(fleetHost ? { fleet: true, fleetHost } : {}), pr: cand.pr, head: cand.head, runKey: target, reviewer, token: r.token, pid: r.pid, startedAt: at, attempt, log, ...(cand.scope ? { scope: cand.scope } : {}), ...(cand.trainRepo ? { trainRepo: cand.trainRepo } : {}), ...(full ? { full: true } : {}) });
          st.picks.push({ at, pr: cand.pr, reviewer, ...(landedPrs.has(cand.pr) ? { postLand: true as const } : {}) });
          writeReviewLoopState(home, st);
          return { r, attempt };
        }); } catch (error) {
          if (String(error).includes('state lock busy')) return { ok: false, deferred: true, line: `#${cand.pr} @${cand.head.slice(0, 12)} 리뷰 루프 상태 잠금 대기 초과 — 다음 틱` };
          throw error;
        }
        if (dispatch && 'held' in dispatch) return { ok: true, line: dispatch.held };
        if (!dispatch) {
          const body = `[리뷰 루프 → GUARDIAN · 리뷰 슬롯/계정 복구 요청] #${cand.pr} @${cand.head.slice(0, 12)} (${reviewer}) — ${cand.why} · 빈 슬롯 0·리뷰어 실패 복구 요청`;
          const id = deps.post(`${env.card.id}:review-recover:${target}`, 'GUARDIAN', body, 'request');
          if (id === false) return { ok: false, line: 'GUARDIAN 우편 실패' };
          locked(() => {
            st = readReviewLoopState(home);
            delete st.retries[target];
            if (st.retryFailedAt) delete st.retryFailedAt[target];
            writeReviewLoopState(home, st);
            return { ok: true, line: '' };
          });
          return { ok: true, line: `#${cand.pr} 슬롯/계정 복구 요청 → GUARDIAN ${id === null ? '이미 있음' : `#${id}`}${freed ? ` · 슬롯 ${freed} 반납` : ''}`, ...(typeof id === 'number' ? { ref: `msg:${id}` } : {}) };
        }
        const { r, attempt } = dispatch;
        if (!s) return { ok: true, line: `#${cand.pr} @${cand.head.slice(0, 12)} 리뷰 재개 · reviewer=${reviewer} · pid ${r.pid}${freed ? ` (사망 슬롯 ${freed} 반납)` : ''}` };
        started += 1;
        // REVIEW-STAGE-ONE-LEDGER: record assigned → running in the ONE review stage ledger.
        try {
          const rio = liveReviewIo(env.stateRoot);
          if (rio) {
            assignReview(rio, { pr: s.pr, head: s.head, actor: env.card.address, via: 'review-loop', reviewer, engine: reviewer, slotToken: r.token, attempt }, ctx.now);
            startReviewRun(rio, { pr: s.pr, head: s.head, actor: env.card.address, via: 'review-loop', reviewer, engine: reviewer, slotToken: r.token, pid: r.pid, attempt }, ctx.now);
          }
        } catch { /* fail-soft */ }
        return { ok: true, line: `#${s.pr} @${s.head.slice(0, 12)} ${s.scope ? `보안 판정(${s.scope}) ` : ''}리뷰 시작 · reviewer=${reviewer}${fams?.length ? ` · author=${fams.join('+')}` : ''} · pid ${r.pid}`, undo: `pid ${r.pid} 정지 ⊕ 슬롯 반납` };
      },
    },
    settle: {
      describe: '끝난 리뷰를 정리 — 슬롯 반납 · 결과 판정(보안 4종 실결함 = 필수 → 작성자 · 그 밖 = 과한 지적 리젝 ⊕ 엣지 FU 분류) · 판정 줄 · 과부하 연속 집계 · PR 내용에 대한 리뷰 실패만 재시도 집계',
      run: (target, ctx): ActionResult => {
        const s = stepOf('settle', target) ?? organSettles.get(target);
        if (!s) return { ok: false, line: `${target}: 방금 판정의 정리가 아니다` };
        return locked(() => {
        if (!settleBudget().hasTime(settleRoomMs)) return { ok: false, deferred: true, line: `settle:${target} · 리뷰 정리 예산 소진 — 다음 틱` };
        st = readReviewLoopState(home);
        const at = ctx.now.toISOString();
        // REVIEW-LOOP-CLEAR-STALE: a same-head result no run of this loop owns — settle from the result file alone (idempotent: a
        // settle record written since the plan wins · no slot · no overload streak · the reviewer is the one the result names)
        if ('adopted' in s) {
          // REVIEW-LOOP-CANDIDATES-MATCH-TRAIN-HOLD: the key is the PR-own diff identity — a settle of an equal-identity OLDER head does
          // not settle this head (a train ask needs this exact head's result on the record), so only a settle of this head is «done».
          if (st.settled[target]?.head === s.head) return { ok: true, line: `#${s.pr} @${s.head.slice(0, 12)} 이미 정리됨 — 다시 정리 안 함` };
          const res = resultOf(s.pr, s.head);
          if (!res) return { ok: true, line: `#${s.pr} @${s.head.slice(0, 12)} 결과를 다시 읽지 못함 — 정리 보류(다음 틱)${unreadableResults.has(target) ? ` · ${unreadableResults.get(target)!.slice(0, 80)}` : ''}` };
          const line = settleDone(s.pr, s.head, res, '', at, ctx.now, target);
          writeReviewLoopState(home, st);
          return { ok: true, line: `${line} · 이 루프 실행 아님(같은 head 옛 결과 정리)` };
        }
        const run = st.runs.find(r => r.log === s.run.log && r.token === s.run.token && (r.runKey ?? runKey(r.pr, r.head)) === target);
        if (!run) return { ok: true, line: `${target} 이미 정리됨` };
        if (s.state === 'stalled' && !finishStall(run, at)) {
          writeReviewLoopState(home, st);
          return { ok: false, deferred: true, line: `${target} pid ${run.pid} 종료 미확인 — 슬롯 유지 · 다음 틱 재시도` };
        }
        deps.release(run.token, { by: `loop:${env.card.id}`, state: s.state, reviewer: run.reviewer });
        if (run.fleet) fleetResult(env.stateRoot, ctx.now.getTime(), s.state === 'done' && !!resultOf(run.pr, run.head));
        st.runs = st.runs.filter(r => r !== run);
        // A failed or stalled execution produced no reading and can be retried under the normal limits.
        if (run.priorResultVersion && s.state !== 'done' && st.unknownRereads) delete st.unknownRereads[target];
        let line: string;
        if (s.state === 'done') {
          const res = resultOf(run.pr, run.head);
          if (!res) { writeReviewLoopState(home, st); return { ok: true, line: `#${run.pr} 결과를 다시 읽지 못함 — 슬롯만 반납 · 다음 틱에 같은 head 결과로 정리` }; }
          st.overload[res.reviewer || run.reviewer] = { streak: 0, lastAt: at };
          line = settleDone(run.pr, run.head, res, run.reviewer, at, ctx.now, target);
        } else if (s.state === 'overload') {
          const routed = lastReviewPlacementFromLog(deps.logTail(run.log));
          const reviewer = routed?.reviewer ?? run.reviewer;
          const prev = st.overload[reviewer]?.streak ?? 0;
          const headKey = runKey(run.pr, run.head);
          const prior = st.overload[reviewer];
          st.overload[reviewer] = { streak: prev + 1, lastAt: at, headKey, headStreak: prior?.headKey === headKey ? (prior.headStreak ?? 0) + 1 : 1 };
          try {
            const rio = liveReviewIo(env.stateRoot);
            if (rio) recordReviewResult(rio, { pr: run.pr, head: run.head, actor: env.card.address, via: 'review-loop', reviewer, reviewed: false, verdict: null, overload: true, ...(routed?.fallback ? { reason: `fallback: ${routed.fallback}` } : {}), failureReason: 'provider overload' }, ctx.now);
          } catch { /* fail-soft */ }
          // Provider overload before a verdict spends neither the head budget nor the failure retry budget.
          line = `#${run.pr} ${reviewer} 과부하 ${prev + 1}회 연속`;
        } else {
          const tail = s.state === 'failed' ? deps.logTail(run.log) : '';
          const routed = lastReviewPlacementFromLog(tail);
          const refused = s.state === 'failed' ? refusalFromLog(tail) ?? staleHeadFromLog(tail, run.head) : null;
          if (run.fleetHost && refused === 'review-placement-unavailable') {
            const now = ctx.now.getTime();
            const rows = st.fleetRefusals ?? [];
            const previous = rows.find(row => row.pr === run.pr && row.head === run.head && row.host === run.fleetHost);
            const attempts = (previous?.attempts ?? 0) + 1;
            const limit = reviewLoopPolicy(pn).sameHeadRunMax;
            st.fleetRefusals = rows.filter(row => !(row.pr === run.pr && row.head === run.head && row.host === run.fleetHost));
            st.fleetRefusals.push({ pr: run.pr, head: run.head, host: run.fleetHost, attempts,
              until: now + reviewLoopPolicy(pn).overloadCoolMin * 60_000, at, log: run.log,
              reason: failureReasonFromLog(tail) ?? refused,
              ...(limit > 0 && attempts >= limit ? { terminal: true as const } : {}) });
          }
          const movedTo = refused?.startsWith('stale-head:') || refused === 'reviewer-mix-head-changed' ? reviewedHeadFromLog(tail, run.head) : null;
          if (movedTo) (st.headNow ??= {})[String(run.pr)] = { old: run.head, now: movedTo, at };
          if (movedTo && run.scope) st.askedHeadGone = [...(st.askedHeadGone ?? []).filter(k => k !== `${run.pr}@${run.head}`), `${run.pr}@${run.head}`].slice(-200);
          const cause = failureReasonFromLog(tail);
          const timedOut = ranOutOfTime(cause);
          const charged = !['waiver-needed', 'stale-head'].includes(refused?.split(':', 1)[0] ?? '') && countsReviewRetry(cause);
          // REVIEW-POOL-NO-VERDICT: every run of this key that ended with no result counts toward the same-head cap (refused · failed ·
          //   stalled) — the reviewer-health split above does not stop a key from being dispatched forever.
          // A run that only learned the PR's current head read nothing: the key is shared by equal diffs, so charging it would hold the new
          // head. A judgment ask stays on its asked head: it is set aside (askedHeadGone), so it does not start again.
          // A review that used up its time did run, so it counts, and the ledger row below is the reviewer's failure on this PR, not a
          // refusal: two in a row move the PR to another reviewer (review.yaml sticky_reassign.pr_time_limit_runs). Uncounted, the same head started again without end (#49679, 11 times).
          if (s.state !== 'stalled' && !movedTo && (timedOut || countsSameHeadRun(refused))) chargeSameHeadRun(st, target, at, reviewLoopPolicy(pn).sameHeadRunMax);
          if (charged) {
            st.retries[target] = (st.retryFailedAt?.[target] ? st.retries[target] ?? 0 : 0) + 1;
            (st.retryFailedAt ??= {})[target] = at;
          }
          try {
            const rio = liveReviewIo(env.stateRoot);
            // REVIEW-REFUSAL-NOT-REVIEWER: a refusal is the PR's state — the row carries `refused` and the failure streak skips it
            if (rio) recordReviewResult(rio, { pr: run.pr, head: run.head, actor: env.card.address, via: 'review-loop', reviewer: routed?.reviewer ?? run.reviewer, reviewed: false, verdict: null, failed: !refused || timedOut, ...(routed?.fallback ? { reason: `fallback: ${routed.fallback}` } : {}), failureReason: cause ? `${s.state}: ${cause}` : s.state, ...(refused && !timedOut ? { refused } : {}),
              // REVIEW-DELTA-FAIL-BLAMES-REVIEWER ①: the run's identity — placement wrote the same run under the same id (slot token ⊕ reviewer)
              ...(run.token ? { runId: `${run.token}#${routed?.reviewer ?? run.reviewer}` } : {}) }, ctx.now);
          } catch { /* fail-soft */ }
          const fullNext = (st.fullNext ?? []).filter(k => k !== target);
          st.fullNext = (refusalWantsFull(refused) && !run.full ? [...fullNext, target] : fullNext).slice(-200);
          // REVIEW-LOOP-HOL-ROUND-CAP: the door refused this PR-own diff over its round cap (`waiver-needed`) — the PR's state, not the
          // reviewer's: hold the key out of the next ticks (no slot · no re-dispatch) until a new PR-own diff gives a new key.
          if (refused?.split(':', 1)[0] === 'waiver-needed') {
            const capReason = [...tail.matchAll(/"reason"\s*:\s*"([a-z0-9-]{1,60})"/gu)].at(-1)?.[1];
            const held = { ...(st.capHeld ?? {}), [target]: { pr: run.pr, head: run.head, at, why: `${refused}${capReason ? ` · ${capReason}` : ''}`, ...(run.scope === 'core' ? { postCheck: true as const } : {}) } };
            st.capHeld = Object.fromEntries(Object.entries(held).slice(-300));
          }
          // All first-round cores of this change are closed and its rounds are used up: another ask of the same change gets the same answer. The door
          // tells the landing so by its stop file, but a rented server writes that file on its own disk, so it is written here too. The question
          // about a landed head (scope core) is not held: the door answers that one over the cap.
          if (refused?.split(':', 1)[0] === 'r1-core-closed' && run.scope !== 'core') {
            const rounds = Number([...tail.matchAll(/"previousRoundCount"\s*:\s*(\d{1,3})/gu)].at(-1)?.[1]);
            if (Number.isSafeInteger(rounds)) writeBudgetStop(env.stateRoot, { pr: run.pr, head: run.head, rounds, why: 'r1-core-closed', at });
            st.capHeld = Object.fromEntries(Object.entries({ ...(st.capHeld ?? {}), [target]: { pr: run.pr, head: run.head, at, why: refused } }).slice(-300));
            // No repair cell: there is nothing for the author to do.
            st.overCapNoted = [...(st.overCapNoted ?? []).filter(k => k !== target), target].slice(-200);
          }
          const retry = charged ? `재시도 집계 ${st.retries[target]}` : '재시도 집계 제외';
          line = `#${run.pr} ${run.reviewer} ${cause ?? s.state} · ${retry}${st.fullNext.includes(target) ? ' · 다음 실행 --full' : ''}`;
        }
        writeReviewLoopState(home, st);
        return { ok: true, line };
        }, true);
      },
    },
    'over-cap-note': {
      describe: '리뷰 문이 r5 상한으로 거절하는 head — 리뷰를 보내지 않고 PR head 당 1회: 열린 PR 은 작성자 재작업 칸(LAND-REPAIR) · 착지된 head·문 없음은 L0(OP) 한 줄',
      run: (target): ActionResult => {
        const s = stepOf('over-cap-note', target) ?? capRequests.get(target);
        if (!s) return { ok: false, line: `${target}: 방금 판정의 상한 줄이 아니다` };
        const mark = () => locked(() => {
          st = readReviewLoopState(home);
          st.overCapNoted = [...(st.overCapNoted ?? []).filter(k => k !== target), target].slice(-200);
          writeReviewLoopState(home, st);
          return { ok: true, line: '' };
        });
        // REVIEW-LOOP-HOL-ROUND-CAP: an open PR's capped head goes to its rework path (LAND-REPAIR cell) once — the L0 line is the
        // fallback (landed head · no door · the door refused).
        let fallback = '';
        if (s.route === 'repair' && deps.repairCapped) {
          let r: ReturnType<NonNullable<ReviewLoopDeps['repairCapped']>>;
          try { r = deps.repairCapped(s.pr, s.head, s.why); } catch (e) { r = { why: String(e).slice(0, 160) }; }
          if (r === 'added' || r === 'exists') {
            mark();
            return { ok: true, line: `#${s.pr} @${s.head.slice(0, 12)} 상한 → 작성자 재작업 칸 LAND-REPAIR-${s.pr} ${r === 'added' ? '등록' : '이미 있음'}`, ref: `cell:LAND-REPAIR-${s.pr}` };
          }
          fallback = ` · 재작업 칸 실패: ${r.why}`;
        }
        if (capRequests.has(target) && st.overCapNoted?.includes(target)) {
          const body = `Review cap exceeded for #${s.pr} @${s.head.slice(0, 12)}. Please approve another review via traffic.json reviewOverCapAllow or issue a waiver. No review was started.`;
          const id = deps.post(`${env.card.id}:over-cap-request:${target}`, env.card.supervisor, body, 'request');
          if (id === false) return { ok: false, line: `Could not request permission for #${s.pr}` };
          return { ok: true, line: `#${s.pr} review cap exception requested from ${env.card.supervisor}`, ...(id !== null ? { ref: `msg:${id}` } : {}) };
        }
        const body = `[리뷰 루프 → ${env.card.supervisor} · 리뷰 상한] #${s.pr} @${s.head.slice(0, 12)} — ${s.why} · 리뷰를 보내지 않았다 · 풀기: OP traffic.json reviewOverCapAllow 에 #${s.pr} ⊕ --over-cap-reason · 또는 OP waiver${fallback}`;
        const id = deps.post(`${env.card.id}:over-cap:${target}`, env.card.supervisor, body, 'info');
        if (id === false) return { ok: false, line: `${env.card.supervisor} 우편 실패` };
        mark();
        return { ok: true, line: `#${s.pr} 상한 줄 → ${env.card.supervisor} ${id === null ? '이미 있음' : `#${id}`}`, ...(typeof id === 'number' ? { ref: `msg:${id}` } : {}) };
      },
    },
    'landed-repair': {
      describe: 'Open one repair cell for a landed PR whose review after landing left core findings',
      run: (target): ActionResult => {
        const r = owedRepairs.find(x => repairKey(x) === target);
        if (!r || !deps.repairPostCheck) return { ok: false, line: `${target}: no landed finding waits for a cell` };
        const done = deps.repairPostCheck(r), id = `POST-LAND-CORE-${r.pr}`;
        if (typeof done === 'object') return { ok: false, line: `#${r.pr} 수리 칸 실패, 다음 틱에 다시: ${done.why}` };
        locked(() => {
          st = readReviewLoopState(home); st.repairAsked = [...(st.repairAsked ?? []), target].slice(-200);
          writeReviewLoopState(home, st);
          return { ok: true, line: '' };
        });
        return { ok: true, line: `#${r.pr} 핵심 지적 ${r.findings.length} → 수리 칸 ${id} ${done === 'added' ? '등록' : '이미 있음'}`, ref: `cell:${id}` };
      },
    },
    'slot-reclaim': {
      describe: '진행 중인 리뷰가 없는데 빈 슬롯 0으로 고착된 유령·만료 슬롯을 회수해 대기를 재개한다',
      run: (target): ActionResult => {
        if (!deps.reclaimSlots) return { ok: false, line: `${target}: 슬롯 회수 문 없음` };
        const fresh = readReviewLoopState(home);
        const activeTokens = new Set(fresh.runs.map(r => r.token).filter((t): t is string => typeof t === 'string' && t.length > 0));
        const res = deps.reclaimSlots(activeTokens);
        if (!res) return { ok: false, line: `${target}: 슬롯 원장 잠금 중 또는 읽기 실패` };
        slotReclaimPlan = null;
        if (res.reclaimed === 0 && (res.free ?? 0) === 0) {
          return { ok: false, line: `${target}: 회수할 고착 슬롯 없음 (빈 슬롯 0${res.detail ? ` · ${res.detail}` : ''})` };
        }
        return {
          ok: true,
          line: `슬롯 ${res.reclaimed}개 회수 → 빈 슬롯 ${res.free ?? '?'}${res.detail ? ` · ${res.detail}` : ''}`,
          ref: `slot:${target}`,
          before: 'free=0',
          after: `reclaimed=${res.reclaimed} free=${res.free ?? '?'}`,
        };
      },
    },
    'waiver-card': {
      describe: '리뷰어가 모두 막힘(Terra·Claude ACP 막힘 ⊕ grok 사용량 상한 이상) — 판정국 델타 waiver 카드 한 장을 L0(OP · JUD 탭 은퇴 12-01)에 · PR head 당 1회',
      run: (target): ActionResult => {
        const s = stepOf('waiver-card', target) ?? waiverCards.get(target);
        if (!s) return { ok: false, line: `${target}: 방금 판정의 카드가 아니다` };
        const body = `[리뷰 루프 → ${env.card.supervisor} · 판정국 델타 waiver 카드] #${s.pr} @${s.head.slice(0, 12)} — 리뷰어가 모두 막혔다: ${s.why} · 선택지: ① 델타 waiver(보안 4종 경로 diff 직접 판정) ② 리뷰어 회복까지 대기 · GLM 대체 없음(CEO 11-01)`;
        const id = deps.post(`${env.card.id}:waiver:${target}`, env.card.supervisor, body, 'request');
        if (id === false) return { ok: false, line: `${env.card.supervisor} 우편 실패` };
        try {
          (require('../../debug/log.js') as typeof import('../../debug/log.js')).debug.log('loop-agent.review-loop', 'waiver-card', {
            target, status: id === null ? 'already-posted' : 'posted', reason: s.why,
            next: 'await waiver decision or reviewer recovery',
          });
        } catch { /* logging never blocks the action */ }
        locked(() => {
          st = readReviewLoopState(home);
          if (!st.waived.includes(target)) st.waived.push(target);
          st.waived = st.waived.slice(-200);
          writeReviewLoopState(home, st);
          return { ok: true, line: '' };
        });
        return { ok: true, line: `${env.card.supervisor} waiver 카드 ${id === null ? '이미 있음' : `#${id}`}`, ...(typeof id === 'number' ? { ref: `msg:${id}` } : {}) };
      },
    },
  };
  // Brain picks can be appended after the rule plan. Both paths spend the same tick budget.
  const boundedActions = Object.fromEntries(Object.entries(actions).map(([name, action]) => [name, {
    ...action,
    async run(target, ctx) {
      const plannedStart = name === 'review' && stepOf('review', target) !== undefined;
      const maintenance = name !== 'review';
      const key = JSON.stringify([name, target]);
      const checkpoint = (deferred: boolean) => {
        if (deferred) deferredMaintenance.add(key);
        else if (!deferredMaintenance.delete(key)) return;
        wall.checkpoint([...deferredMaintenance]);
      };
      const spends = name === 'settle' ? settleBudget() : wall;
      if (!spends.hasTime(name === 'settle' ? settleRoomMs : 0) && !(plannedStart && started < startMin)) {
        if (maintenance) checkpoint(true);
        const phase = name === 'review' ? '시작' : '정리';
        return { ok: false, deferred: true, line: `${name}:${target} · 리뷰 ${phase} 예산 소진 — 다음 틱` };
      }
      if ((name === 'settle' ? settleAttempted : attempted) >= actionLimit) {
        if (maintenance) checkpoint(true);
        return { ok: false, deferred: true, line: `리뷰 틱 행동 상한 ${actionLimit} — 다음 틱` };
      }
      if (name === 'settle') settleAttempted += 1;
      else attempted += 1;
      const t0 = nowMs();
      try {
        // A guaranteed start still goes through the usual slot, identity and same-head admission checks.
        const result = plannedStart ? await action.run(target, ctx) : await withTickBudget(spends, () => action.run(target, ctx));
        if (maintenance) checkpoint(result.deferred === true);
        return result;
      } finally {
        phaseMs[plannedStart ? 'start' : 'reclaim'] += nowMs() - t0;
      }
    },
  } satisfies typeof action]));
  return { observe, plan, actions: boundedActions, slotLimitedActions: new Set(Object.keys(boundedActions)) };
}

function appendVerdict(home: string, row: VerdictRow): void {
  try { mkdirSync(home, { recursive: true }); appendFileSync(join(home, 'verdicts.jsonl'), `${JSON.stringify(row)}\n`); } catch { /* the state row carries it */ }
}

// ── live doors ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const LEDGER_TAIL_BYTES = 768 * 1024; // not-policy: read window of the land ledger (a few hours of rows)

export const triagePath = (dir: string, pr: number, head: string): string => join(dir, `triage-${pr}-${head.slice(0, 12)}.json`);

/** A saved completed review of this head (the same file the land graph reads) as the loop's view. */
export function readReviewResultView(dir: string, pr: number, head: string): ReviewResultView | null {
  let j: Record<string, unknown>;
  const file = join(dir, `pr-${pr}-${head.slice(0, 12)}.json`);
  let resultVersion: string;
  try { const stat = statSync(file); const text = readFileSync(file, 'utf8'); resultVersion = `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${createHash('sha256').update(text).digest('hex')}`; j = JSON.parse(text) as Record<string, unknown>; }
  catch (error) {
    // No file means no result yet. An existing but unreadable result must not be
    // mistaken for that case: observation holds the wait and retries next tick.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  if (j.reviewed !== true || j.invalid === true || typeof j.verdict !== 'string' || j.headCommit !== head) return null;
  const { readTerraReview } = require('../../cli/land-graph-cli.js') as typeof import('../../cli/land-graph-cli.js');
  const t = readTerraReview(dir, pr, head);
  const strs = (v: unknown) => (Array.isArray(v) ? v.map(x => (typeof x === 'string' ? x : JSON.stringify(x))) : []);
  return {
    ...readReviewProof(j),
    resultVersion, verdict: j.verdict, ...(typeof j.fallback === 'string' ? { fallback: j.fallback } : {}),
    reviewer: typeof j.reviewer === 'string' ? j.reviewer : '',
    security: t?.securityFindings ?? [],
    securityReviewed: !!t && (j.projectedFrom === 'stage-ledger/review' ? j.securityReviewed === true : Array.isArray(j.securityFindings)),
    mustFix: strs(j.mustFix), shouldFix: strs(j.shouldFix),
  };
}

/** The triage file the land graph reads (src/cli/land-graph-cli.ts readTerraReview): a clear round of a non-PASS/WARN verdict. */
export function writeTriageFile(dir: string, pr: number, head: string, row: VerdictRow, by: string): boolean {
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(triagePath(dir, pr, head), JSON.stringify({ verdict: 'clear', headCommit: head, by, reviewer: row.reviewer,
      reviewVerdict: row.verdict, rejected: row.rejected, edge: row.edge, at: row.at }));
    return true;
  } catch { return false; }
}

interface ReviewProduction {
  review_results_per_hour: number;
  pregate_greens_per_hour: number;
  review_production_zero: number;
}

// Use the same receipt clock as GREEN intake. Filter by time before parsing historical files.
function readProduction(results: string, green: string, now: number, minutes: number): ReviewProduction | null {
  const recent = (at: number) => at > now - minutes * 60_000 && at <= now;
  let reviews = 0;
  let receipts = 0;
  try {
    for (const name of readdirSync(results)) {
      const match = /^pr-(\d+)-([a-f0-9]{12})\.json$/i.exec(name);
      if (!match) continue;
      const file = join(results, name);
      if (!recent(statSync(file).mtimeMs)) continue;
      let row;
      try { row = JSON.parse(readFileSync(file, 'utf8')); }
      catch (error) { if (error instanceof SyntaxError) continue; throw error; }
      if (row?.reviewed === true && row.invalid !== true && typeof row.verdict === 'string'
        && typeof row.headCommit === 'string' && row.headCommit.startsWith(match[2])) reviews++;
    }
    for (const name of readdirSync(green)) {
      const match = /^(\d+)-[a-f0-9]{12}-[\w.-]+$/i.exec(name);
      if (!match) continue;
      const dir = join(green, name);
      const file = statSync(join(dir, 'receipt.json'), { throwIfNoEntry: false });
      if (!file || !recent(file.mtimeMs)) continue;
      const receipt = greenReceiptIn(dir, Number(match[1]));
      if (receipt && recent(receipt.at)) receipts++;
    }
  } catch { return null; } // Missing or unreadable evidence cannot prove a drought.
  return { review_results_per_hour: reviews * 60 / minutes, pregate_greens_per_hour: receipts * 60 / minutes,
    review_production_zero: Number(reviews === 0 && receipts === 0) };
}

export interface ReviewLoopLiveIo {
  resultsDir?: string;
  greenDir?: string;
  /** Asks origin which head a merged PR landed on. */
  landedGit?: GitRun;
  now?: () => number;
  slotRoot?: string;
  reviewCap?: () => number | null;
  resolveRepo?: () => { root: string | null; slug: string | null };
  runGh?: (args: string[], opts?: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number }) => { ok: boolean; stdout: Buffer | string };
  spawnReview?: (
    args: readonly string[],
    opts: { bin?: string; cwd?: string; detached: boolean; stdio: ['ignore', number, number]; env: NodeJS.ProcessEnv },
  ) => { pid?: number; unref: () => void };
}

/** GUARDIAN-ALLOC-PUBLISH-LIVE (#47081 r1 m1): the child env of one review run, from its decision — terra gets ONLY the pace-picked
 *  codex account (ELANOUS_CODEX_ACCOUNT) · claude-acp gets its Claude home without that variable (an empty value masks a parent's
 *  pin) ⊕ ELANOUS_REVIEW_TERRA_ALLOWED · any other reviewer: nothing. */
export function reviewerChildEnv(reviewer: string, decision: { readonly env: Readonly<Record<string, string>>; readonly blocked: Readonly<Partial<Record<string, string>>> }): Record<string, string> {
  if (reviewer === 'terra') return decision.env.ELANOUS_CODEX_ACCOUNT ? { ELANOUS_CODEX_ACCOUNT: decision.env.ELANOUS_CODEX_ACCOUNT } : {};
  if (reviewer === 'claude-acp') {
    const { ELANOUS_CODEX_ACCOUNT: _codex, ...rest } = decision.env;
    return { ...rest, ELANOUS_CODEX_ACCOUNT: '', ELANOUS_REVIEW_TERRA_ALLOWED: decision.blocked.terra ? '0' : '1' };
  }
  return {};
}

export function liveReviewLoopDeps(env: BodyEnv, io: ReviewLoopLiveIo = {}): ReviewLoopDeps {
  const staged = !!(io.reviewCap || io.spawnReview); // an injected cap or review process stands in for the real hosts and remote
  const { getElanousConfigDir } = require('../../elanous-config-dir.js') as typeof import('../../elanous-config-dir.js');
  const { homedir } = require('node:os') as typeof import('node:os');
  const { ReviewSlotLedger } = require('../../agent-substrate/review-runner-guard.js') as typeof import('../../agent-substrate/review-runner-guard.js');
  // REVIEW-LOOP-REPO-MEMO (12-09 sampled: every identityKey/sameIdentity call resolved the repo again → one `git config` spawn each,
  // ~8 calls per waiting PR per tick at 1–2 s per spawn on the loaded HQ): the land repo is resolved once per checkout per minute.
  const repoMemo = new Map<string, { at: number; repo: { root: string | null; slug: string | null } }>();
  const resolveRepo = (trainRepo?: string): { root: string | null; slug: string | null } => {
    const mk = trainRepo ?? '';
    const t = (io.now ?? Date.now)();
    const hit = repoMemo.get(mk);
    if (hit && t - hit.at < 60_000) return hit.repo;
    const repo = resolveRepoNow(trainRepo);
    repoMemo.set(mk, { at: t, repo });
    return repo;
  };
  function resolveRepoNow(trainRepo?: string): { root: string | null; slug: string | null } {
    const { resolveLandRepo } = require('../../cli/land-graph-cli.js') as typeof import('../../cli/land-graph-cli.js');
    // The queued checkout's origin identifies the repository even when the launcher supplies no GH_REPO.
    // HOST-PATH-LITERALS-TO-CFG: the ledger carries a token (`${hq.root}/latest`) or a legacy host literal — resolve it on THIS
    // host (config paths.* ⊕ $HOME) so a row written at the office HQ reads right on the Linux DR HQ (12-13 «failed without a reason»).
    if (trainRepo) {
      const { resolvePortablePathLive } = require('../../kit/host-paths/live.js') as typeof import('../../kit/host-paths/live.js');
      return resolveLandRepo({ defaultRoot: resolvePortablePathLive(trainRepo), env: { ...process.env, GH_REPO: undefined } });
    }
    if (io.resolveRepo) return io.resolveRepo();
    const { HQ_REPO_DIR } = require('../../release-loop/green-triage.js') as typeof import('../../release-loop/green-triage.js');
    return resolveLandRepo({ defaultRoot: HQ_REPO_DIR });
  }
  const resultsDir = () => io.resultsDir ?? join(getElanousConfigDir(), 'review-results');
  const landings = () => savedLandings(env.stateRoot, io.landedGit ?? landedGitAt(resolveRepo().root ?? process.cwd(), 20_000));
  const pidAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code !== 'ESRCH'; } };
  const root = io.slotRoot ?? process.env.ELANOUS_REVIEW_SLOT_ROOT ?? join(homedir(), 'elanous-hq/seat-state/OP/review-acp-slots');
  const ledgerDeps = { root, stateRoot: env.stateRoot, capOverride: io.reviewCap, now: io.now ?? Date.now, host: hostname(), pid: process.pid, pidAlive };
  const capNow = (): number | null => { const c = new ReviewSlotLedger(ledgerDeps).cap(); return 'cap' in c ? c.cap : null; };
  const ledger = () => new ReviewSlotLedger(ledgerDeps);
  const identities = new Map<string, ReturnType<typeof createReceiptIdentity>>();
  const identityFor = (trainRepo?: string) => {
    const repo = resolveRepo(trainRepo).root;
    if (!repo) return null;
    let identity = identities.get(repo);
    if (!identity) { identity = createReceiptIdentity({ git: gitAt(repo), policy: loadReceiptIdentityPolicy, ...(env.stateRoot ? { store: sharedIdentityStore(env.stateRoot) } : {}) }); identities.set(repo, identity); }
    return identity;
  };
  return {
    ...(io.now ? { nowMs: io.now } : {}),
    identityKey(_pr, head, trainRepo) {
      try {
        const identity = identityFor(trainRepo)?.of(head);
        if (!identity?.ok) return null;
        return loadReceiptIdentityPolicy().ownChangeLinesEqual ? identity.lines : identity.patchId;
      } catch { return null; }
    },
    sameIdentity(_pr, oldHead, newHead, verdict, trainRepo) {
      try {
        const identity = identityFor(trainRepo);
        if (!identity) return false;
        return verdict ? identity.carries(verdict.toLowerCase() === 'fail' ? 'review-fail' : 'review-clear', oldHead, newHead).same
          : identity.same(oldHead, newHead).same;
      } catch { return false; }
    },
    fleetRoom: io.reviewCap ? undefined : liveFleetRoom,
    reviewerZeroRouting(now) {
      const { loadReviewMixPolicy } = require('../../kit/review-mix/index.js') as typeof import('../../kit/review-mix/index.js');
      const policy = loadReviewMixPolicy();
      const allocation = readLlmAllocationLedger(env.stateRoot, { now, ...(policy.adaptive?.snapshotMaxAgeMin === undefined ? {} : { maxAgeMin: policy.adaptive.snapshotMaxAgeMin }) });
      if (!allocation.ok) return null;
      if (!allocation.snapshot.reviewRouting.blocked || typeof allocation.snapshot.reviewRouting.blocked !== 'object'
          || Array.isArray(allocation.snapshot.reviewRouting.blocked)) return null;
      return { mix: policy.mix, blocked: { ...allocation.snapshot.reviewRouting.blocked,
        ...Object.fromEntries(policy.forbid.map(reviewer => [reviewer, 'forbidden by review policy'])) } };
    },
    production: (now, minutes) => readProduction(resultsDir(), io.greenDir ?? liveGreenDir(seatStateRoot()), now, minutes),
    landRows() {
      const p = join(env.stateRoot, 'land-graph', 'ledger.jsonl');
      try {
        if (!existsSync(p)) return null;
        const size = statSync(p).size; const fd = openSync(p, 'r');
        try {
          const len = Math.min(size, LEDGER_TAIL_BYTES); const buf = Buffer.alloc(len);
          readSync(fd, buf, 0, len, size - len);
          const lines = buf.toString('utf8').split('\n'); if (size > len) lines.shift();
          return lines.flatMap(l => { try { return l ? [JSON.parse(l) as Record<string, unknown>] : []; } catch { return []; } });
        } finally { closeSync(fd); }
      } catch { return null; }
    },
    decide(pr, authorFamilies) {
      // RES-LLM-ALLOC-UNDER-GUARDIAN: read Guardian's allocation ledger first (0 autonomous selection).
      // GUARDIAN-ALLOC-PUBLISH-LIVE: a fresh snapshot = the Guardian's split, decided by the one live decision (independence ·
      // sticky · failure streaks kept) · older than review.yaml adaptive.snapshot_max_age_min = stale → computed live (same function).
      const { liveReviewDecision } = require('../../kit/review-mix/live.js') as typeof import('../../kit/review-mix/live.js');
      const { loadReviewMixPolicy } = require('../../kit/review-mix/index.js') as typeof import('../../kit/review-mix/index.js');
      const maxAgeMin = (() => { try { return loadReviewMixPolicy().adaptive?.snapshotMaxAgeMin; } catch { return undefined; } })();
      const alloc = readLlmAllocationLedger(env.stateRoot, { consumer: 'REVIEW-LOOP', recordAudit: true, ...(maxAgeMin !== undefined ? { maxAgeMin } : {}) });
      if (alloc.ok && maxAgeMin === undefined) return decideReviewFromAllocation(alloc.snapshot, pr, authorFamilies);
      if (alloc.ok) {
        const rr = alloc.snapshot.reviewRouting;
        return liveReviewDecision(pr, { stateRoot: env.stateRoot, ...(authorFamilies !== undefined ? { authorFamilies } : {}),
          allocation: { mix: rr.mix, ...(rr.supply ? { supply: rr.supply } : {}), claudeAccount: rr.activeClaudeAccount, claudeHome: rr.activeClaudeHome } });
      }
      if (!alloc.missing) {
        return {
          pr,
          primary: 'claude-acp',
          reviewer: null,
          order: [],
          fallback: [],
          blocked: { terra: alloc.error, 'claude-acp': alloc.error, 'gemini-acp': alloc.error, 'agy-claude': alloc.error, grok: alloc.error },
          claudeAccount: null,
          env: {},
          slot: 0,
          total: 1,
          fingerprint: `reviewer=none · primary=claude-acp · mix=terra:0/claude-acp:50/gemini-acp:50 · slot=0/1 · pr=${pr}`,
          line: `[llm-alloc] #${pr} fail-closed: ${alloc.error}`,
        };
      }
      return liveReviewDecision(pr, { stateRoot: env.stateRoot, ...(authorFamilies !== undefined ? { authorFamilies } : {}) });
    },
    judgeRequests() {
      const rio = liveReviewIo(env.stateRoot);
      if (!rio) return [];
      const read = rio.store.read();
      if (!read.ok) return [];
      return judgeRequestWaits(projectReviewLedger(read.rows));
    },
    unverified(gone, now, maxMin) {
      const read = liveReviewIo(env.stateRoot)?.store.read();
      return read?.ok ? unverifiedLine(projectReviewLedger(read.rows), landings(), gone, now, maxMin) : null;
    },
    landedRepairs(done) {
      const read = liveReviewIo(env.stateRoot)?.store.read();
      return read?.ok ? postCheckRepairs(projectReviewLedger(read.rows), landings(), (pr, head) => {
        try {
          const row = JSON.parse(readFileSync(join(resultsDir(), `pr-${pr}-${head.slice(0, 12)}.json`), 'utf8')) as SavedPostCheck & { reviewed?: boolean; invalid?: boolean; headCommit?: string; verdict?: unknown };
          return row.reviewed === true && row.invalid !== true && row.headCommit === head && typeof row.verdict === 'string' ? row : null;
        } catch { return null; }
      }, done) : null;
    },
    repairPostCheck(r) {
      const { repairCellDeps } = require('../../cli/land-graph-cli.js') as typeof import('../../cli/land-graph-cli.js');
      const { planCellNew, loadCellDoorPolicy } = require('../../kit/cell-door/index.js') as typeof import('../../kit/cell-door/index.js');
      const rc = repairCellDeps().repairCell!, board = rc.board(), id = `POST-LAND-CORE-${r.pr}`;
      if (!board) return { why: 'no current board' };
      if (board.ids.has(id)) return 'exists';
      try {
        const { cell } = rc.policy(), plan = planCellNew({ id, sceneId: `GOAL-${id}-PROOF`, bindGoal: false, universeUsesScene: true, claims: r.findings,
          edges: [`Inputs outside the reported failure keep their result: ${r.findings[0]}`], universeEvent: `The reported failure is made with synthetic input: ${r.findings[0]}` }, loadCellDoorPolicy());
        rc.add(board.version, { origin: { by: 'generator', generator: 'post-land-core', purpose: 'work' }, id, title: `Repair core findings left on landed PR #${r.pr}`, owner: cell.owner, dispatchKind: 'code', source: `PR #${r.pr}`,
          priority: cell.priority, contract: plan.contract, doneCriterion: plan.doneCriterion,
          body: [`PR #${r.pr} landed on head ${r.head.slice(0, 12)} after its review rounds were used up. The review after the landing found:`, ...r.findings.map(f => `- ${f}`),
            'Repair main. Findings in the same file go into one PR.'].join('\n') });
        return 'added';
      } catch (e) { return { why: String(e).slice(0, 200) }; }
    },
    landQueueP0() {
      try {
        const rows = parseQueue(readFileSync(landTrainQueuePath(env.stateRoot), 'utf8'));
        return new Set(rows.filter(row => /^p0\b/u.test(row.note)).map(row => row.pr));
      } catch { return null; }
    },
    mustToday() {
      const roster = readRoster(env.stateRoot);
      const version = roster?.version ?? (require('../../release-loop/working-version.js') as typeof import('../../release-loop/working-version.js'))
        .liveWorkingVersion({ ledgerRoot: env.stateRoot }).version;
      const ids = new Set(listChecklist(version, env.stateRoot).items.filter(item => item.must?.version === version).map(item => item.id));
      const snapshot = readOpenPrSnapshotFile(env.stateRoot, { slug: resolveRepo().slug });
      if (!snapshot) return new Set<number>();
      return new Set(snapshot.prs.filter(pr => [...prCellIds(pr)].some(id => ids.has(id))).map(pr => pr.number));
    },
    async directRounds(now) {
      const { slug, root } = resolveRepo();
      const snapshot = readOpenPrSnapshotFile(env.stateRoot, { slug });
      const ttl = liveGhGovernorPolicy()?.snapshot.ttlSec;
      if (!snapshot || !ttl || snapshot.fetchedAt > +now || +now - snapshot.fetchedAt > ttl * 1000)
        throw new Error('Open PR snapshot missing or stale');
      const { directReviewRounds } = await import('../../kit/review-rounds/directions.js');
      const { repairPorts } = await import('../../kit/gate-desk/review-repair.js');
      const { localMergeFact } = await import('../../kit/review-rounds/live.js');
      return directReviewRounds(env.stateRoot, snapshot.prs, now, { ...repairPorts(env.stateRoot, now),
        ...(root ? { merge: (head: string, base: string) => localMergeFact(root, head, base) } : {}),
        post: (to, body, key) => { if (this.post(key, to, body, 'request') === false) throw new Error('Delivery failed'); } });
    },
    proactiveStillEligible(pr, head, nowMs) {
      const snapshot = readOpenPrSnapshotFile(env.stateRoot, { slug: resolveRepo().slug });
      const maxAge = liveGhGovernorPolicy()?.snapshot.ttlSec;
      return !!snapshot && !!maxAge && snapshot.fetchedAt <= nowMs && nowMs - snapshot.fetchedAt <= maxAge * 1000
        && snapshot.prs.some(row => row.number === pr && row.headRefOid === head && !row.isDraft && row.state === 'OPEN');
    },
    proactiveGreenWaits(nowMs) {
      const snapshot = readOpenPrSnapshotFile(env.stateRoot, { slug: resolveRepo().slug });
      // The list says which PRs exist; every wait's head is read again before a start. With the 60 s refresh age as the limit the whole
      // queue vanished from about half of the ticks (12-23 03h: 6 of 11 ticks saw 1-2 waits, the others 209-217).
      const maxAge = liveGhGovernorPolicy()?.snapshot.staleMaxSec;
      if (!snapshot || !maxAge || snapshot.fetchedAt > nowMs || nowMs - snapshot.fetchedAt > maxAge * 1000)
        throw new Error('open PR snapshot missing or stale');
      const dirs = indexPregateReceiptDirs('', 'PREGATE-GREEN', io.greenDir ?? liveGreenDir(seatStateRoot()));
      const roster = readRoster(env.stateRoot);
      const version = roster?.version ?? (require('../../release-loop/working-version.js') as typeof import('../../release-loop/working-version.js'))
        .liveWorkingVersion({ ledgerRoot: env.stateRoot }).version;
      const cells = listChecklist(version, env.stateRoot).items;
      const ledger = liveReviewIo(env.stateRoot)?.store.read();
      if (!ledger?.ok) throw new Error('review ledger unreadable');
      const { entries } = projectReviewLedger(ledger.rows);
      const { policy } = livePullPolicy();
      const rank = roster && rosterRank(roster, roster.version);
      const green = proactiveGreenWaits(snapshot.prs, cells, policy, rank, (pr, head) => {
        const prior = entries.get(reviewSubject(pr, head));
        // A failed spawn may leave our own request pending. Resume it without another KPI row.
        if (prior && (prior.via !== 'review-loop' || prior.reviewed || prior.scope || prior.state === 'consumed')) return;
        for (const path of dirs.get(pr) ?? []) {
          const receipt = greenReceiptIn(path, pr);
          if (receipt?.head === head) return receipt.at;
        }
        return undefined;
      });
      const { open_unreviewed_after_min: afterMin = 0, open_unreviewed_max: max = 0 } = env.card.policies ?? {};
      if (!max) return green;
      // GREEN heads come first. The rest of the open PRs follow, so a PR outside the board, the train and the receipts is still read.
      const { docsOnly, loadReviewHoldPolicy } = require('../../land-graph/review-hold.js') as typeof import('../../land-graph/review-hold.js');
      const hold = loadReviewHoldPolicy();
      const { parse } = require('yaml') as typeof import('yaml');
      const { policiesDir } = require('../../kit/ops-values/reader.js') as typeof import('../../kit/ops-values/reader.js');
      const order = parse(readFileSync(join(policiesDir(), 'review-order.yaml'), 'utf8')) as { customer_prefixes: string[]; customer_suffixes: string[] };
      const named = new Set(green.map(w => w.pr));
      const at = (pr: { number: number; headRefOid: string }) => entries.get(reviewSubject(pr.number, pr.headRefOid));
      return [...green, ...openUnreviewedWaits(snapshot.prs, cells, policy, rank, { nowMs, afterMin, max,
        skip: pr => named.has(pr.number) || !!at(pr)?.reviewed || docsOnly(pr.files.map(f => f.path), hold)
          || !!readReviewResultView(resultsDir(), pr.number, pr.headRefOid),
        tried: pr => !!at(pr),
        first: pr => pr.files.some(f => order.customer_prefixes.some(x => f.path.startsWith(x)) || order.customer_suffixes.some(x => f.path.endsWith(x))) })];
    },
    secondReadings(green, askMs) {
      if (!green.length) return new Set();
      // One answer costs up to a second when the head was never compared before (12-31: 168 s for 369 heads), so an answer is kept for a
      // while and a round stops asking after `askMs`. A head not asked yet waits among the other GREEN ones.
      const now = io.now ?? Date.now;
      const file = join(agentHome(env.stateRoot, env.card.id), 'second-readings.json');
      let kept: Record<string, { at: number; second: boolean }> = {};
      try { kept = JSON.parse(readFileSync(file, 'utf8')) as typeof kept; } catch { /* the first round asks */ }
      const keyOf = (w: ReviewWait) => `${w.pr}@${w.head}`;
      const answers = Object.fromEntries(green.flatMap(w => kept[keyOf(w)] ? [[keyOf(w), kept[keyOf(w)]!]] : []));
      const freshMs = pn('identity_memo_miss_ttl_min') * 60_000;
      const due = green.filter(w => !(now() - (answers[keyOf(w)]?.at ?? 0) < freshMs))
        .sort((a, b) => (answers[keyOf(a)]?.at ?? 0) - (answers[keyOf(b)]?.at ?? 0));
      const until = now() + askMs;
      const { slug, root } = resolveRepo();
      const snapshot = readOpenPrSnapshotFile(env.stateRoot, { slug });
      if (!root || !snapshot) throw new Error('repository or open PR list unreadable');
      // A PR without a saved review has no second reading: the land graph is asked only about the others.
      const read = new Set(readdirSync(resultsDir()).map(name => Number(/^pr-(\d+)-/u.exec(name)?.[1])));
      const prs = new Map(snapshot.prs.map(pr => [pr.number, pr]));
      const { liveReviewHoldFor } = require('../../cli/land-graph-cli.js') as typeof import('../../cli/land-graph-cli.js');
      const { landHoldOf } = require('../../kit/fleet-conductor/light-repair.js') as typeof import('../../kit/fleet-conductor/light-repair.js');
      const hold = liveReviewHoldFor(env.stateRoot, dirname(resultsDir()), root);
      for (const w of due) {
        const pr = prs.get(w.pr);
        if (now() >= until) break;
        const second = !!pr && read.has(w.pr) && hold.awaitsSecondReading({ number: w.pr, head: w.head, title: pr.title ?? '',
          labels: (pr.labels ?? []).map(l => l.name), files: pr.files.map(f => f.path) }, landHoldOf(env.stateRoot, w.pr));
        answers[keyOf(w)] = { at: now(), second };
      }
      try {
        mkdirSync(dirname(file), { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(answers)); renameSync(tmp, file);
      } catch { /* the next round asks again */ }
      return new Set(Object.keys(answers).filter(key => answers[key]!.second));
    },
    p0GreenWaits() {
      // A P0 car with a GREEN receipt must enter review even without a review-required ledger row.
      // Bind it to the receipt head, so a new head gets one new request, never a stale one.
      try {
        const receipts = liveGreenDir(seatStateRoot());
        return parseQueue(readFileSync(landTrainQueuePath(env.stateRoot), 'utf8')).flatMap(row => {
          if (!/^p0\b/u.test(row.note)) return [];
          const head = row.note.match(/\bhead=([a-f0-9]{12,40})\b/iu)?.[1];
          const receipt = row.note.match(/\breceipt=([\w.-]+)(?=\s|$)/u)?.[1];
          if (!head || !receipt || !receipt.startsWith(`${row.pr}-`)) return [];
          const green = greenReceiptIn(join(receipts, receipt), row.pr);
          if (!green || green.receipt !== receipt || !green.head.toLowerCase().startsWith(head.toLowerCase())) return [];
          if (readReviewResultView(resultsDir(), row.pr, green.head)) return [];
          return [{ pr: row.pr, head: green.head, since: new Date(green.at).toISOString() }];
        });
      } catch { return []; }
    },
    trainRequests(nowMs, maxAgeMin) {
      const rio = liveReviewIo(env.stateRoot);
      if (!rio) return [];
      const read = rio.store.read();
      if (!read.ok) return [];
      return trainRequestWaits(projectReviewLedger(read.rows), nowMs, maxAgeMin);
    },
    overCap(pr, head) {
      // The review door's own word (self-review-cli writes review-loop-breaker-<PR>.json when it refuses a head over r5) ⊕ the OP list
      // it reads (traffic.json reviewOverCapAllow) — no second count of review rounds here.
      let lock: { head?: unknown; reason?: unknown } | null;
      try { lock = JSON.parse(readFileSync(join(resultsDir(), `review-loop-breaker-${pr}.json`), 'utf8')) as { head?: unknown; reason?: unknown } | null; } catch { return null; }
      if (!lock || lock.reason !== 'review-cap-exceeded' || typeof lock.head !== 'string' || lock.head.toLowerCase() !== head.toLowerCase()) return null;
      const { readOpReviewOverCapAllow } = require('../../agent-substrate/self-review-cli.js') as typeof import('../../agent-substrate/self-review-cli.js');
      if (readOpReviewOverCapAllow()?.includes(pr)) return null;
      return 'r5 리뷰 상한 초과 · OP 허용 목록(traffic.json reviewOverCapAllow) 밖';
    },
    repairLanded(now) {
      const { root } = resolveRepo();
      if (!root) throw new Error('no repository to read main from'); // logged; the status line says «미측정» after an hour
      const { livePostLandRepairs } = require('../../cli/land-graph-cli.js') as typeof import('../../cli/land-graph-cli.js');
      livePostLandRepairs(env.stateRoot, root, now);
    },
    repairCapped(pr, head, why) {
      // REVIEW-LOOP-HOL-ROUND-CAP: the land steward's repair-cell door (policy graphs/loop-agents/land-steward/repair-cell.yaml ·
      // the board's `checklist add` · the cell's goal-contract@1) — the same LAND-REPAIR-<PR> id the land graph uses (one cell per PR).
      const { repairCellDeps } = require('../../cli/land-graph-cli.js') as typeof import('../../cli/land-graph-cli.js');
      const { repairCellContract } = require('../../land-graph/repair-cell.js') as typeof import('../../land-graph/repair-cell.js');
      const rc = repairCellDeps().repairCell!;
      const policy = rc.policy(); const board = rc.board();
      if (!board) return { why: 'no current board' };
      const id = `${policy.cell.idPrefix}${pr}`;
      if (board.ids.has(id)) return 'exists';
      const cls = 'review-cap';
      const h12 = head.slice(0, 12);
      const input = {
        id, title: `land repair #${pr}: ${cls} — review door refuses head ${h12} over its round cap`.slice(0, 160),
        owner: policy.cell.owner, priority: policy.cell.priority, dispatchKind: policy.cell.dispatchKind,
        body: [
          `PR: #${pr} · head: ${h12}`,
          `refusal: ${cls} — ${why.slice(0, 300)}`,
          'prescription: the review door refuses this PR-own diff (r5 round cap) — read the saved review must-fix, push a new PR-own diff that addresses it (the review loop reviews the new head on its own), or ask OP for an over-cap grant',
          'Auto-registered by the review loop (REVIEW-LOOP-HOL-ROUND-CAP): the capped head is skipped so the review queue behind it keeps moving.',
        ].join('\n'),
        doneCriterion: `#${pr} merged or obsolete-closed, or a new head is reviewed and no longer refused for ${cls}`, source: `PR #${pr}`,
        contract: repairCellContract(id, pr, cls),
      };
      // the id on an older board → re-register it on this board (the repair-cell pass's own rule · CONFLICT-REWORK-SKIP-VERDICT)
      try { rc.add(board.version, input); } catch (e) {
        if (!/다른 판에 이미 있는 칸|already (?:exists )?on another board/u.test(String(e))) throw e;
        rc.add(board.version, input, { reuse: true });
      }
      return 'added';
    },
    authorFamilies(pr, head, trainRepo, timeoutMs) {
      // One `gh pr view` per PR×head (gh door), cached under the agent home — a later head (another hand's commits) is read again.
      // A failed read or an unreadable policy = null → the loop holds that PR this tick (fail closed), never «unknown author».
      const home = agentHome(env.stateRoot, env.card.id); const cacheFile = join(home, 'pr-authors.json');
      const key = `${pr}@${head.slice(0, 12)}`;
      let cache: Record<string, ReturnType<typeof authorSource>> = {};
      try { cache = JSON.parse(readFileSync(cacheFile, 'utf8')) as typeof cache; } catch { cache = {}; }
      let src = cache[key];
      if (!src?.cells) {
        const { ghInvocation } = require('../../cli/land-graph-cli.js') as typeof import('../../cli/land-graph-cli.js');
        const repo = resolveRepo(trainRepo);
        const { cwd } = ghInvocation([], repo);
        const ghOpts = {
          ...(cwd ? { cwd } : {}),
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
          ...(repo.slug ? { env: { ...process.env, GH_REPO: repo.slug } } : {}),
        };
        const runGh = io.runGh ?? (require('../../git-fs/gh-cli.js') as typeof import('../../git-fs/gh-cli.js')).runGhCliWithResult;
        const read = readAuthorSource(pr, args => runGh(args[0] === 'pr' && repo.slug ? [...args, '--repo', repo.slug] : args, ghOpts));
        if (!read) return null;
        src = { ...read, head };
        cache[key] = src;
        try {
          mkdirSync(home, { recursive: true }); const tmp = `${cacheFile}.${process.pid}.tmp`;
          writeFileSync(tmp, JSON.stringify(Object.fromEntries(Object.entries(cache).slice(-300)))); renameSync(tmp, cacheFile);
        } catch { /* next tick re-reads */ }
      }
      const { loadReviewMixPolicy } = require('../../kit/review-mix/index.js') as typeof import('../../kit/review-mix/index.js');
      try { return reviewAuthors(env.stateRoot, pr, src, loadReviewMixPolicy()); } catch { return null; }
    },
    freeSlots(reclaimStale = true) {
      const cap = capNow(); if (cap === null) return null;
      // REVIEW-LOOP-SLOT-RECLAIM (12-09 measured: 10 slot dirs held since 09:36 by a dead tick pid · heartbeat never renewed · cap 10 →
      // free 0 for 4 h+ · 0 reviews started while 45–59 waited): the ledger reclaims a stale holder only inside acquire(), and the plan
      // calls acquire only when this count says free > 0 — a dead holder could never be reclaimed. Reclaim first; then count only the
      // holders the ledger itself does not call stale (a busy mutex skips the archive but never counts a stale holder as occupied).
      const l = ledger();
      if (reclaimStale) try { l.reclaimStale(); } catch { /* counted below */ }
      let occupied = 0;
      try {
        occupied = readdirSync(root).filter(n => /^\d+\.d$/u.test(n)).filter(n => {
          let owner: Record<string, unknown> | undefined;
          try { owner = JSON.parse(readFileSync(join(root, n, 'owner.json'), 'utf8')) as Record<string, unknown>; } catch { owner = undefined; }
          return !l.isStale(owner);
        }).length;
      } catch { occupied = 0; }
      return Math.max(0, cap - occupied);
    },
    hostRoom() {
      if (staged) return null;
      const { livePlacementDeps, placementRoom } = require('../../agent-substrate/review-placement.js') as typeof import('../../agent-substrate/review-placement.js');
      const placement = livePlacementDeps(env.stateRoot, { loopRoute: 'review' });
      return placementRoom({ localHost: placement.localHost, hosts: placement.hosts().hosts });
    },
    currentHeads(prs) {
      if (staged && !io.resolveRepo) return null;
      const repo = resolveRepo().root;
      if (!repo || !prs.length) return null;
      const r = gitAt(repo, { timeoutMs: 15_000 })(['ls-remote', 'origin', ...prs.map(pr => `refs/pull/${pr}/head`)], { env: { GIT_TERMINAL_PROMPT: '0' } });
      if (r.status !== 0) return null;
      return new Map([...r.stdout.matchAll(/^([0-9a-f]{40})\trefs\/pull\/(\d+)\/head$/gmu)].map(m => [Number(m[2]), m[1]!]));
    },
    reclaimSlots(activeTokens) {
      const r = ledger().reclaimOrphaned(activeTokens);
      if ('status' in r) return { reclaimed: 0, free: null, detail: r.status };
      return { reclaimed: r.reclaimed.length, free: this.freeSlots(false) };
    },
    result: (pr, head) => readReviewResultView(resultsDir(), pr, head),
    alive: pidAlive,
    logTail(path) { try { const t = readFileSync(path, 'utf8'); return t.slice(-4000); } catch { return ''; } },
    start(pr, head, reviewer, log, opts) {
      const a = ledger().acquire({ pr: String(pr), head, seat: env.card.address, engine: reviewer });
      if (a.status !== 'acquired') return { ok: false, why: `slot ${a.status}` };
      const { loadReviewMixPolicy, reviewerModel } = require('../../kit/review-mix/index.js') as typeof import('../../kit/review-mix/index.js');
      const { selfReviewArgsFor } = require('../../llm-route/route-cli.js') as typeof import('../../llm-route/route-cli.js');
      let args: string[]; let extraEnv: Record<string, string> = {};
      try {
        const policy = loadReviewMixPolicy();
        args = selfReviewArgsFor({ engine: policy.reviewers[reviewer].engine, model: reviewerModel(reviewer, policy) } as Parameters<typeof selfReviewArgsFor>[0]);
        if (opts?.full) args = [...args, '--full'];
        if (reviewer === 'claude-acp' || reviewer === 'terra') extraEnv = reviewerChildEnv(reviewer, this.decide(pr, opts?.authorFamilies));
        // SMART-RECEIPT-GAPS-REVIEW: name the adder of --full (fullNext = the last run of this head was refused before any model call).
        if (opts?.full) {
          const { REVIEW_FULL_BY_ENV, fullByValue } = require('../../kit/review-loop/full-request.js') as typeof import('../../kit/review-loop/full-request.js');
          extraEnv = { ...extraEnv, [REVIEW_FULL_BY_ENV]: fullByValue('review-loop:fullNext', 'last run of this head refused before a model call (delta-base-invalid / delta-diff-unavailable)') };
        }
        // JUD-KINGDOM-LOOP-TAKEOVER: a security-only judgment carries the judge-standards instruction (security4.review_request.context)
        if (opts?.scope === 'security-4') {
          const { loadJudgeStandards } = require('../../kit/judge-standards/index.js') as typeof import('../../kit/judge-standards/index.js');
          const ctxText = loadJudgeStandards().security4.reviewRequest?.context;
          if (ctxText) args = [...args, '--context-text', ctxText];
        }
      } catch (e) { ledger().release(a.token, { refused: String(e) }); return { ok: false, why: `reviewer args: ${e instanceof Error ? e.message : String(e)}` }; }
      if (args.some(x => /glm|z-?ai|zhipu/iu.test(x))) { ledger().release(a.token, { refused: 'forbidden reviewer' }); return { ok: false, why: 'forbidden reviewer (GLM)' }; }
      let fd: number;
      try { fd = openSync(log, 'a'); }
      catch (e) { ledger().release(a.token, { refused: String(e) }); return { ok: false, why: `log open: ${e instanceof Error ? e.message : String(e)}` }; }
      let pid: number | undefined;
      try {
        const repo = resolveRepo(opts?.trainRepo);
        if (opts?.trainRepo && (!repo.root || !repo.slug)) {
          const why = 'Land train checkout is missing or has no GitHub origin';
          ledger().release(a.token, { refused: why });
          return { ok: false, why };
        }
        const spawnOpts = {
          bin: join(import.meta.dir, '../../agent-substrate/review-wait.ts'),
          detached: true,
          stdio: ['ignore', fd, fd] as ['ignore', number, number],
          ...(repo.root ? { cwd: repo.root } : {}),
          env: { ...process.env, ...extraEnv, ...(opts?.fleetHost ? { ELANOUS_REVIEW_FLEET_HOST: opts.fleetHost } : {}), ...(repo.slug ? { GH_REPO: repo.slug } : {}), ELANOUS_REVIEW_SLOT_TOKEN: a.token, ELANOUS_REVIEW_LOOP_HEAD: head, ELANOUS_REVIEW_OVERLOAD_EXCLUDED: JSON.stringify(opts?.overloadExcluded ?? []), [REVIEW_LOOP_MIX_ENV]: '1' },
        };
        const child = io.spawnReview
          ? io.spawnReview(['self', 'review', String(pr), '--json', ...args], spawnOpts)
          : (require('../../instance/spawn-elanous.js') as typeof import('../../instance/spawn-elanous.js')).spawnElanous(['self', 'review', String(pr), '--json', ...args], spawnOpts);
        pid = child.pid;
        if (!pid) { ledger().release(a.token, { refused: 'spawn failed' }); return { ok: false, why: 'spawn failed' }; }
        child.unref();
        try { writeFileSync(`${log}.cmd`, `self review ${pr} --json ${args.join(' ')}\n`); }
        catch (e) { console.error(`review-loop: command record ${log}.cmd failed: ${String(e)}`); }
        return { ok: true, token: a.token, pid };
      } catch (e) {
        // Once spawned, keep the token and return the pid so the loop tracks the live child.
        if (pid) { console.error(`review-loop: post-spawn setup failed: ${String(e)}`); return { ok: true, token: a.token, pid }; }
        ledger().release(a.token, { refused: String(e) });
        return { ok: false, why: `spawn failed: ${e instanceof Error ? e.message : String(e)}` };
      } finally { try { closeSync(fd); } catch { /* Do not lose a spawned child's identity. */ } }
    },
    release(token, outcome) { if (token) ledger().release(token, outcome); },
    heartbeat(token) { if (token) ledger().heartbeat(token); },
    stop(pid) { try { process.kill(pid, 'SIGTERM'); return true; } catch { return false; } },
    writeTriage: (pr, head, row) => writeTriageFile(resultsDir(), pr, head, row, `loop:${env.card.id}`),
    post: (key, to, body, kind) => (require('../live.js') as typeof import('../live.js')).livePostResult(env.stateRoot, env.card, env.card.id)(key, to, body, kind),
  };
}

/** REVIEW-CAP-ZERO-1209 E3 (12-09 21:00 P0 · #44540@d379e2bd ⊕ #44545@dd28fa4f «terra failed»): a run started for an older head;
 *  `self review` reviews the PR's CURRENT head, so the run's own head has no result → «failed» → terra's failure streak (2 of 3) while
 *  the review itself was done on the new head. When the run's log names a reviewed head (`headCommit` / `currentHeadCommit`) that is
 *  not the run's head, the run is refused `stale-head:<new12>` — the PR's state, not the reviewer's health (the streak skips refused
 *  rows · no retry charge). Null = the log names no other head. */
export function staleHeadFromLog(logTail: string, runHead: string): string | null {
  const other = reviewedHeadFromLog(logTail, runHead);
  return other ? `stale-head:${other.slice(0, 12)}` : null;
}

/** The head the run's log says was reviewed when it is not the run's head (full sha as logged) · null = same head or none named. */
export function reviewedHeadFromLog(logTail: string, runHead: string): string | null {
  const heads: string[] = [];
  for (const m of logTail.matchAll(/"(?:currentHeadCommit|headCommit|prHead)"\s*:\s*"([0-9a-f]{7,40})"/gu)) heads.push(m[1]!);
  const run = runHead.trim().toLowerCase();
  if (!run) return null;
  const same = (h: string) => h.startsWith(run) || run.startsWith(h);
  return [...heads].reverse().find(h => !same(h)) ?? null;
}
