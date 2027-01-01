import type { ReviewWait } from './waits.js';
import { coreProofSettled, openCore, type ReviewProof, type ScenePass } from './proof.js';
import { isUnparsedFailPlaceholder } from './unparsed-placeholder.js';
// kit/review-loop — JUD-LOOP-REVIEW (대표 11-30 18:4x «네» · 판정국 루프화 · REVIEW-1 탭 흡수). Pure decisions of the review loop:
// which review-required PRs to review this tick (inside the review slot cap), which reviewer (the ONE review mix —
// graphs/policies/review-mix.yaml · kit/review-mix decideReviewer — minus a reviewer that overloaded overload_streak_max times in a
// row), what a finished run means (done · overload · failed · stalled) and how a review result is triaged (보안 4종 실결함만 구속 ·
// 과한 지적 리젝 — 대표 11-29 17:0x). IO lives in src/loop-agent/v3/review-loop-kind.ts.
//
// 세 얼굴: 관측 = the land graph's review-required rows ⊕ the slot ledger ⊕ <home>/review-loop.json (runs · overload streaks ·
//          retries · verdict rows) / 판단 근거 = review-mix.yaml ⊕ the agent.yaml policies / 수복과 인계 = overload ×N → the other
//          half · both halves out → grok (usage < cap) · grok out too → one 판정국 delta-waiver card to the L0 (JUD) · no result
//          past no_result_min → stop that run · at stall_max_per_head → one supervisor incident. GLM is never a reviewer (refused here too).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { liveReviewerKeys, type ReviewDecision, type Reviewer } from '../review-mix/index.js';

export { REVIEW_LOOP_POLICY_NAMES } from './policy-names.js';

/** Both green intake and self review use this release. It permits a review, never a clearing
 *  verdict. The identity door handles unchanged diffs before a new round is requested. */
export function reviewAtCap(input: {
  rounds: number; limit: number; heads: readonly string[]; head: string | undefined; unreadable: number;
  ownDiff: boolean; r1: { open: number; lateWarningHead?: string; passHead?: string } | null;
}) {
  const { r1, head, heads } = input;
  if (!r1 || input.rounds < input.limit) return null;
  if (r1.open > 0) return 'r1-core-open';
  if (input.rounds !== input.limit || input.unreadable || !head || heads.includes(head)) return null;
  if (r1.lateWarningHead && heads.includes(r1.lateWarningHead)) return 'late-finding-confirmation';
  return input.ownDiff && r1.passHead && heads.includes(r1.passHead) ? 'post-pass-delta' : null;
}

export interface ReviewLoopPolicy {
  readonly overloadStreakMax: number;
  readonly overloadCoolMin: number;
  readonly overloadTrialMin?: number;
  /** A reviewer a lever took out is back when no review has started this many minutes after it (absent = only overloadCoolMin). */
  readonly swapNoStartMin?: number;
  readonly noResultMin: number;
  readonly retryMax: number;
  /** REVIEW-POOL-NO-VERDICT: runs of one key (PR-own diff) that may end with no result before the key is held (0 = no cap). */
  readonly sameHeadRunMax: number;
  readonly stallMaxPerHead?: number;
  readonly retryExpireMin: number;
  readonly reviewWaitingMax: number;
  /** TRAIN-REVIEW-SELF-DISPATCH: a land-train request older than this (first asked) is no longer served (the train re-asks while it
   *  still holds the head · a forgotten head never draws a review). */
  readonly trainRequestMaxAgeMin: number;
}
export function reviewLoopPolicy(pn: (name: string) => number): ReviewLoopPolicy {
  return { overloadStreakMax: pn('overload_streak_max'), overloadCoolMin: pn('overload_cool_min'), overloadTrialMin: pn('overload_trial_min'), swapNoStartMin: pn('swap_no_start_min'), noResultMin: pn('no_result_min'),
    retryMax: pn('retry_max'), sameHeadRunMax: pn('same_head_run_max'), stallMaxPerHead: pn('stall_max_per_head'), retryExpireMin: pn('retry_expire_min'), reviewWaitingMax: pn('review_waiting_max'), trainRequestMaxAgeMin: pn('train_request_max_age_min') };
}

export const runKey = (pr: number, head: string, identity?: string | null): string => `${pr}@${identity ? `id:${identity}` : head.slice(0, 12)}`;

export interface RunRow {
  readonly fleet?: boolean;
  readonly fleetHost?: string;
  /** Keep the timeout classification across ticks while SIGTERM takes effect or needs retrying. */
  stopPending?: boolean;
  readonly pr: number; readonly head: string; readonly reviewer: Reviewer;
  readonly token: string | null; readonly pid: number | null; readonly startedAt: string; readonly attempt: number; readonly log: string;
  /** JUD-KINGDOM-LOOP-TAKEOVER: a security-only judgment for the judge butler. */
  readonly scope?: string;
  /** REVIEW-REFUSAL-NOT-REVIEWER: this run was started `--full` (after a delta-base-invalid refusal) — never twice in a row. */
  readonly full?: boolean;
  readonly trainRepo?: string;
  readonly runKey?: string;
  readonly priorResultVersion?: string;
}
export interface VerdictRow {
  readonly at: string; readonly pr: number; readonly head: string; readonly reviewer: string; readonly verdict: string;
  readonly disposition: Triage['disposition']; readonly must: readonly string[]; readonly edge: readonly string[]; readonly rejected: readonly { text: string; why: string }[];
}
/** `swap` = a healing lever took the reviewer out; absent = the reviewer's own overload answers did. */
export interface OverloadRow { streak: number; lastAt: string; swap?: true; headKey?: string; headStreak?: number }
export interface ReviewLoopState {
  v: 1;
  runs: RunRow[];
  /** Consecutive overloads per reviewer (a completed review by that reviewer resets it). */
  overload: Record<string, OverloadRow>;
  /** Reviewer failures on this PR content per pr@head12 — retry_max bounds them. */
  retries: Record<string, number>;
  /** Last charged failure. Counters without this timestamp predate reviewer-only accounting. */
  retryFailedAt?: Record<string, string>;
  /** A placement refusal concerns this host and head only. Never spend a reviewer retry on it. */
  fleetRefusals?: { pr: number; head: string; host: string; until: number; attempts?: number; terminal?: true; reason?: string; at?: string; log?: string }[];
  /** Settled pr@head12 → the verdict row (the round ended: clear, or must-fix to the author). */
  settled: Record<string, VerdictRow>;
  /** Started unknown-count re-read, keyed by PR-own diff. */
  unknownRereads?: Record<string, number>;
  /** Incidents opened for a pr@head12 (one per run key). */
  incidents: string[];
  /** Delta-waiver cards sent (pr@head12 · one per head). */
  waived: string[];
  /** REVIEW-REFUSAL-NOT-REVIEWER: pr@head12 whose last run was refused `delta-base-invalid` → the next run adds `--full`. */
  fullNext?: string[];
  /** TRAIN-REVIEW-SELF-DISPATCH: pr@head12 whose review the door refuses over the r5 cap without an OP allow-list grant — one OP line
   *  each, never a dispatch. */
  overCapNoted?: string[];
  /** REVIEW-BUDGET-STOPS-ONE-PR: pr@head12 whose post-check left core findings and whose repair cell is on the board. */
  repairAsked?: string[];
  /** REVIEW-LOOP-HOL-ROUND-CAP (12-10 03:3x: #43890 · #44096 · #44292 dispatched every tick all night — the door refused each
   *  `waiver-needed` (r5 cap), the settle did not charge a retry, the next tick picked the same three heads again · 0 reviews ran):
   *  run key (PR-own diff identity) → the door's own cap refusal of that head. The plan skips it without a slot, routes it to its
   *  owner once (over-cap-note · overCapNoted) and reviews again only when a new PR-own diff gives the PR a new key. */
  capHeld?: Record<string, { pr: number; head: string; at: string; why: string; postCheck?: true }>;
  /** REVIEW-CAP-ZERO-1209 E3: PR → the head a stale-head run actually reviewed (`old` = the head the land graph's last decision
   *  named). A wait still on `old` is keyed by `now` (the PR's current head) — never re-dispatched on the old head. */
  headNow?: Record<string, { old: string; now: string; at: string }>;
  /** REVIEW-POOL-NO-VERDICT (12-13 measured: #45628 — 77 terra runs on one head in 24h, 73 «failed» · a stale-head refusal and a
   *  reviewer failure are not charged to `retries`, so nothing bounded the key): run key → runs that ended with no result (failed ·
   *  stalled · refused; provider overload is excluded). At `same_head_run_max` the key is held (no slot · an L0 incident) until a new PR-own diff gives
   *  the PR a new key — a same-head re-review with no new diff is 0. */
  headRuns?: Record<string, { n: number; at: string }>;
  /** pr@head a judgment asked for whose own run found the PR on another head: nothing can read it, so it is not started again. */
  askedHeadGone?: string[];
  /** The one-time return of runs counted before «an unread run is no round» held (returnUnreadRuns) is done. */
  unreadRunsReturned?: boolean;
  /** Timeouts follow the actual PR head, even when the review key uses diff identity. */
  stalls?: Record<string, number>;
  /** Last stall time per PR/head. The count is retained as the failure signal after the hold expires. */
  stallAt?: Record<string, string>;
  /** Picks this agent made (reviewer per run · the GLM-0 proof reads it). */
  picks: { at: string; pr: number; reviewer: string; /** a reading after the landing */ postLand?: true }[];
  kpi?: { review_queue_depth?: number; review_wait_p50_min?: number; review_waiting: number; review_stuck?: number; running: number; cap: number | null; at?: string; split?: ReviewWaitSplit };
}

/** REVIEW-WAIT-COUNT-MISMATCH (12-10 04:4x: stage-slots «리뷰 대기 39 · p50 ~2095분» while this loop held 13, all capped/settled —
 *  the stage signal counted every `requested` row left in the review ledger: 34 on closed/merged PRs or superseded heads, 5 on PRs
 *  the land graph moved to merge-conflict). The ONE wait split both readers use: this loop's waits (land graph review-required at the
 *  PR's current head ⊕ judge ⊕ train asks) → `supply` (reviewable: held only for a slot · not measured yet) and `blocked` (this loop's
 *  own hold: capped · over-cap · retries exhausted · no reviewer). A ledger row outside the split is a dead row, never waiting supply. */
export interface ReviewWaitSplit { readonly supply: number; readonly blocked: number; readonly supplySince: readonly string[] }

/** The split of one tick: the plan's slot-only holds ⊕ the waits the tick could not plan yet (not measured · unreadable author/result —
 *  still reviewable) = supply · the plan's other holds = blocked. Pure. */
export function reviewWaitSplit(plan: Pick<Plan, 'waiting' | 'slotWaits'>, notPlanned: readonly { since: string }[]): ReviewWaitSplit {
  const supply = [...plan.slotWaits, ...notPlanned];
  return { supply: supply.length, blocked: Math.max(0, plan.waiting - plan.slotWaits.length), supplySince: supply.map(w => w.since) };
}

/** The split the guardian's stage signal reads (null = no fresh split: the loop wrote none within `maxAgeMin`). Pure. */
export function reviewWaitSplitOf(state: unknown, nowMs: number, maxAgeMin: number): (ReviewWaitSplit & { at: string }) | null {
  const kpi = (state as { kpi?: { at?: unknown; split?: Partial<ReviewWaitSplit> } } | null)?.kpi;
  const at = typeof kpi?.at === 'string' ? Date.parse(kpi.at) : NaN;
  const sp = kpi?.split;
  if (!Number.isFinite(at) || nowMs - at > maxAgeMin * 60_000 || at - nowMs > 60_000 || !sp) return null;
  if (typeof sp.supply !== 'number' || typeof sp.blocked !== 'number' || !Array.isArray(sp.supplySince)) return null;
  return { at: kpi!.at as string, supply: sp.supply, blocked: sp.blocked, supplySince: sp.supplySince.filter((x): x is string => typeof x === 'string') };
}
export const emptyReviewLoopState = (): ReviewLoopState => ({ v: 1, runs: [], overload: {}, retries: {}, settled: {}, incidents: [], waived: [], picks: [] });
export const reviewLoopStatePath = (home: string): string => join(home, 'review-loop.json');
/** No file yet = a new loop. A file that cannot be read is not empty: the runs, rounds and verdicts in it are real, and the next write
 *  would replace them. So this throws, and the caller changes nothing. */
export function readReviewLoopState(home: string): ReviewLoopState {
  const path = reviewLoopStatePath(home);
  let text: string;
  try { text = readFileSync(path, 'utf8'); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return emptyReviewLoopState();
    throw new Error(`review-loop state not read, nothing changed: ${String(e).slice(0, 160)}`);
  }
  let d: unknown;
  try { d = JSON.parse(text); } catch { d = null; }
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw new ReviewLoopStateBroken(path);
  return { ...emptyReviewLoopState(), ...d as Partial<ReviewLoopState>, v: 1 };
}
export class ReviewLoopStateBroken extends Error {
  constructor(path: string, kept?: string) {
    super(kept ? `review-loop state is broken: kept as ${basename(kept)}, this tick stops, the next one starts anew`
      : `review-loop state is broken, nothing changed: ${path}`);
  }
}
/** The loop's own read at the start of a tick. A broken file is moved aside under the lock and the tick stops, so the loss is said once
 *  and the file can be put back; the next tick finds no file and goes on. */
export function openReviewLoopState(home: string, now = Date.now()): ReviewLoopState {
  try { return readReviewLoopState(home); }
  catch (e) { if (!(e instanceof ReviewLoopStateBroken)) throw e; }
  return withReviewLoopStateLock(home, () => {
    try { return readReviewLoopState(home); } // another writer may have replaced it meanwhile
    catch (e) {
      if (!(e instanceof ReviewLoopStateBroken)) throw e;
      const path = reviewLoopStatePath(home); const kept = `${path}.broken-${now}`;
      renameSync(path, kept);
      throw new ReviewLoopStateBroken(path, kept);
    }
  });
}
export function writeReviewLoopState(home: string, s: ReviewLoopState): boolean {
  try {
    if (!existsSync(home)) mkdirSync(home, { recursive: true });
    const p = reviewLoopStatePath(home); const tmp = `${p}.${process.pid}.tmp`;
    s.picks = s.picks.slice(-200);
    writeFileSync(tmp, JSON.stringify(s)); renameSync(tmp, p);
    return true;
  } catch { return false; }
}

/**
 * REVIEW-LOOP-STATE-LOCK (12-09 · #44647 review): every writer of review-loop.json (observe · review · settle · over-cap · waiver,
 * in this tick or an overlapping one) does its read-modify-write inside ONE lock — a mkdir lock dir next to the state file. A holder
 * whose pid is gone (same host) or whose lock is older than `staleMs` is broken (archived by rename, never silently reused). Waits up to
 * `waitMs`, then throws — the caller reports «state busy» and the next tick retries; it never writes outside the lock.
 */
export function withReviewLoopStateLock<T>(home: string, fn: () => T, o: { waitMs?: number; staleMs?: number; now?: () => number } = {}): T {
  const now = o.now ?? Date.now;
  if (!existsSync(home)) mkdirSync(home, { recursive: true });
  const dir = `${reviewLoopStatePath(home)}.lock.d`;
  const { hostname } = require('node:os') as typeof import('node:os');
  const host = hostname();
  const deadline = now() + (o.waitMs ?? 15_000);
  const nap = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    try {
      mkdirSync(dir);
      writeFileSync(join(dir, 'owner.json'), JSON.stringify({ pid: process.pid, host, at: now() }));
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      let owner: { pid?: number; host?: string; at?: number } = {};
      try { owner = JSON.parse(readFileSync(join(dir, 'owner.json'), 'utf8')) as typeof owner; } catch { /* torn or not yet written */ }
      const dead = owner.host === host && typeof owner.pid === 'number' && (() => { try { process.kill(owner.pid!, 0); return false; } catch { return true; } })();
      const old = typeof owner.at === 'number' && now() - owner.at > (o.staleMs ?? 120_000);
      if (dead || old) { try { renameSync(dir, `${dir}.broken-${now()}-${process.pid}`); } catch { /* another waiter broke it first */ } continue; }
      if (now() > deadline) throw new Error('review-loop state lock busy');
      Atomics.wait(nap, 0, 0, 20);
    }
  }
  try { return fn(); } finally {
    try { const { rmSync } = require('node:fs') as typeof import('node:fs'); rmSync(dir, { recursive: true, force: true }); } catch { /* the stale rule frees it */ }
  }
}

/** What a saved review result says (review-results/pr-<PR>-<head12>.json · a completed review only). */
export interface ReviewResultView extends ReviewProof {
  readonly verdict: string; readonly reviewer: string; readonly fallback?: string; readonly resultVersion?: string;
  /** Security-4 findings (structured securityFindings · securityClass · security-4 category findings without disposition). */
  readonly security: readonly string[];
  readonly securityReviewed?: boolean;
  readonly mustFix: readonly string[]; readonly shouldFix: readonly string[];
}

/** «Provider said: too many at once» — the only failure that moves a PR off its sticky reviewer. */
export const OVERLOAD_RE = /overload|rate[ _-]?limit|too many requests|\b429\b|\b529\b|at capacity|usage limit|quota exceeded/iu;

export type RunState = 'running' | 'done' | 'overload' | 'failed' | 'stalled';
export function runState(run: RunRow, o: { alive: boolean; result: ReviewResultView | null; logTail: string; now: Date; policy: ReviewLoopPolicy }): RunState {
  if (run.priorResultVersion && (!o.result?.resultVersion || o.result.resultVersion === run.priorResultVersion)) o = { ...o, result: null };
  // A late verdict wins after exit. While the writer is alive, keep its slot without signalling it again.
  if (run.stopPending && o.result && o.alive) return 'running';
  if (run.stopPending && !o.result) return 'stalled';
  if (o.result) return 'done';
  if (o.alive) return o.now.getTime() - Date.parse(run.startedAt) >= o.policy.noResultMin * 60_000 ? 'stalled' : 'running';
  if (refusalFromLog(o.logTail) === 'review-placement-unavailable') return 'failed';
  // GitHub's limits are ours, not the reviewer's.
  const said = failureReasonFromLog(o.logTail), ours = /github|graphql|gh-governor/iu;
  // A vendor's own wire words name it as well as its name does: no tool of ours prints them.
  const provider = /\b(?:provider|model|terra|codex|openai|claude|anthropic|gemini|google|agy|grok|xai|llm)\b|overloaded_error|rate_limit_(?:error|exceeded)|resource_exhausted|\b529\b|hit your (?:[\w-]+ )?limit/iu;
  // A new explicitly named source starts a new message; intervening lines preserve the active provenance.
  const otherSource = /\b[\w.-]+\s+api\s+error\b/iu;
  // Plain output preserves the most recently named source across continuation lines.
  let ownSource = false;
  let source: 'ours' | 'provider' | null = null;
  for (const line of o.logTail.split(/\r?\n/u)) {
    if (ours.test(line)) ownSource = true;
    else if (/\b(?:reviewer|provider)\b/iu.test(line)) ownSource = false;
    if (ours.test(line)) source = 'ours';
    else if (provider.test(line)) source = 'provider';
    else if (/\breviewer\b/iu.test(line)) source = 'provider';
    else if (otherSource.test(line)) source = null;
    if (source === 'provider') ownSource = false;
    if (!said && OVERLOAD_RE.test(line) && !ownSource && source === 'provider') return 'overload';
  }
  if (said) {
    if (!OVERLOAD_RE.test(said) || ours.test(said)) return 'failed';
    return provider.test(said) || /\breviewer\b/iu.test(said) || source === 'provider' ? 'overload' : 'failed';
  }
  return 'failed';
}

// REVIEW-NO-HARDCODED-REVIEWERS B3a: «a reviewer of the mix» = a key of the shipped review policy (was a name list)
const placementReviewers = (): ReadonlySet<string> => new Set(liveReviewerKeys());
/** A failed placement fallback still belongs to the reviewer that received the PR — any reviewer of the mix, not only terra.
 *  REVIEW-LEDGER-REAL-REVIEWER (12-09 00:1x P0): the match was terra-only (#43690 · claude-acp → terra was the one fallback then),
 *  so a run that fell to grok and failed («Authentication required» on a host with no grok sign-in) was written as a TERRA failure
 *  under the assigned lane — three of them put terra on a 60-min failure streak, which sent every next PR to grok, which failed
 *  again and re-armed terra's streak (a self-feeding loop: 12-08 14:36Z, 5 grok auth failures recorded as terra). */
export function lastReviewPlacementFromLog(logTail: string): { reviewer: string; fallback: string } | null {
  // The LAST placement wins first, then its name is checked: an unknown last name (glm) answers null — never an earlier terra.
  const match = [...logTail.matchAll(/"reviewer"\s*:\s*"([^"]*)"\s*,\s*"fallback"\s*:\s*("(?:[^"\\]|\\.)*")/gu)].at(-1);
  if (!match || !placementReviewers().has(match[1]!)) return null;
  try { return { reviewer: match[1]!, fallback: JSON.parse(match[2]!) as string }; }
  catch { return null; }
}

/** Why a run ended with no result, from its own output (the `self review --json` line's `failureReason`) — the ledger keeps the
 *  real cause (agy «Authentication required» · «ACP handshake timeout (60000ms)») instead of the bare state (REVIEW-FAILURE-REASON ·
 *  12-02 «failed=failed» hid two different gemini-acp faults). Last occurrence wins · one line · ≤ 200 chars · null = none found. */
export function failureReasonFromLog(logTail: string): string | null {
  let last: string | null = null;
  for (const m of logTail.matchAll(/"failureReason"\s*:\s*("(?:[^"\\]|\\.)*")/gu)) {
    try { const v = JSON.parse(m[1]!) as unknown; if (typeof v === 'string' && v.trim()) last = v; } catch { /* a cut string: skip */ }
  }
  if (last === null) {
    const refusal = refusalFromLog(logTail);
    if (refusal) return `refused: ${refusal}`;
    // Early exits such as a failed gh diff use the JSON error field.
    for (const m of logTail.matchAll(/"error"\s*:\s*("(?:[^"\\]|\\.)*")/gu)) {
      try { const v = JSON.parse(m[1]!) as unknown; if (typeof v === 'string' && v.trim()) last = v; } catch { /* a cut string: skip */ }
    }
    if (last === null) return null;
  }
  return last.replace(/\s+/gu, ' ').trim().slice(0, 200);
}

/** REVIEW-POOL-NO-VERDICT: does a run that ended with this refusal count toward the same-head cap? A relay/placement refusal ran
 *  nothing (no body · no model) and a round-cap refusal is held by `capHeld` already — every other no-result run counts. This has
 *  held for as long as `headRuns` exists (12-13), so no stored count is owed to «no host» runs and none has to be given back. Pure. */
export function countsSameHeadRun(refused: string | null): boolean {
  const kind = refused?.split(':', 1)[0] ?? '';
  return !['waiver-needed', 'review-placement-unavailable', 'github-budget-refused'].includes(kind);
}
/** A failure hold is bounded, but its counter/incident remains available for the auditor. */
export function reviewHoldExpired(at: string | undefined, now: Date, expireMin: number): boolean {
  if (!at || expireMin <= 0) return false;
  const started = Date.parse(at);
  return Number.isFinite(started) && now.getTime() - started >= expireMin * 60_000;
}

export function stallBudgetSpent(st: ReviewLoopState, pr: number, head: string, policy: ReviewLoopPolicy, now?: Date): boolean {
  const max = policy.stallMaxPerHead;
  const key = runKey(pr, head);
  return max !== undefined && max > 0 && (st.stalls?.[key] ?? 0) >= max
    && !reviewHoldExpired(st.stallAt?.[key], now ?? new Date(), policy.retryExpireMin);
}

export function chargeReviewStall(st: ReviewLoopState, run: RunRow, at = new Date().toISOString()): void {
  const key = runKey(run.pr, run.head);
  const stalls = st.stalls ??= {};
  stalls[key] = (stalls[key] ?? 0) + 1;
  (st.stallAt ??= {})[key] = at;
}

/** REVIEW-POOL-NO-VERDICT: is this key at the same-head cap (held · never dispatched by any path) ? Pure. */
export function sameHeadSpent(st: Pick<ReviewLoopState, 'headRuns'>, key: string, max: number, now?: Date, expireMin?: number): boolean {
  const row = st.headRuns?.[key];
  return max > 0 && (row?.n ?? 0) >= max && !reviewHoldExpired(row?.at, now ?? new Date(), expireMin ?? 0);
}
/** Count one no-result run of `key`. Mutates `st`. Bounded: past 500 keys the oldest keys still under the cap are dropped — a
 *  key at the cap is never dropped (dropping it would re-open the same diff). */
export function chargeSameHeadRun(st: ReviewLoopState, key: string, at: string, max = 0): void {
  const prev = st.headRuns?.[key]?.n ?? 0;
  const next = { ...(st.headRuns ?? {}) };
  delete next[key];
  next[key] = { n: prev + 1, at };
  let over = Object.keys(next).length - 500;
  for (const k of Object.keys(next)) {
    if (over <= 0) break;
    if (k === key || (max > 0 && next[k]!.n >= max)) continue;
    delete next[k]; over -= 1;
  }
  st.headRuns = next;
}

/** Give back, once, the runs an older build counted although they read nothing (12-22: 14 of the 33 held PRs). Only a key at the cap is
 *  touched, and only by what the review ledger proves: the last `n` counted runs of the head whose run set the count (same PR, same
 *  time) that ended because the head was replaced or the GitHub budget refused. A run without such a row stays counted. */
export function returnUnreadRuns(st: ReviewLoopState, rows: readonly { at: string; pr?: number; head?: string; via?: string; refused?: string; reviewed?: boolean }[], max: number): void {
  const kindOf = (refused?: string) => refused?.split(':', 1)[0] ?? '';
  const runs = rows.filter(r => r.via === 'review-loop' && r.reviewed === false);
  for (const [key, count] of Object.entries(st.headRuns ?? {})) {
    if (max <= 0 || count.n < max) continue;
    const pr = Number(key.split('@', 1)[0]);
    const head = runs.find(r => r.pr === pr && r.at === count.at)?.head;
    if (!head) continue;
    const counted = runs.filter(r => r.pr === pr && r.head === head && r.at <= count.at
      && !['waiver-needed', 'review-placement-unavailable'].includes(kindOf(r.refused))).slice(-count.n);
    const unread = counted.filter(r => ['reviewer-mix-head-changed', 'github-budget-refused'].includes(kindOf(r.refused))).length;
    if (!unread) continue;
    st.headRuns![key] = { ...count, n: count.n - unread };
    st.incidents = st.incidents.filter(k => k !== key);
  }
  st.unreadRunsReturned = true;
}

/** Charge only explicit reviewer/output failures. Unknown exits and stalls carry no evidence about the diff. */
export function countsReviewRetry(reason: string | null): boolean {
  if (!reason) return false;
  return /^(?:retry-failed-|refused: )?(?:no[ -]verdict[ -]line|unreadable[ -](?:review[ -])?output|reviewer[ -]refused[ -](?:the[ -])?diff|delta-assessment-(?:invalid|incomplete))(?:$|[:.])/iu.test(reason);
}

/** REVIEW-REFUSAL-NOT-REVIEWER (12-06 16:2x 실측: terra·claude-acp «3 failed runs in a row → out 60 min» — every one of those runs
 *  was `self review` refusing the PR before any model call: `delta-base-invalid` (main-merge-resolution-unknown · delta over the
 *  char budget) ⊕ `waiver-needed` (round cap)). A refusal is the PR's state, not the reviewer's health: the `self review --json`
 *  line's `refusal` (⊕ its `deltaRefusal`) → `<refusal>[:<deltaRefusal>]` · none → null. */
export function refusalFromLog(logTail: string): string | null {
  const last = (key: string): string | null => {
    let v: string | null = null;
    for (const m of logTail.matchAll(new RegExp(`"${key}"\\s*:\\s*"([A-Za-z0-9._:-]{1,80})"`, 'gu'))) v = m[1]!;
    return v;
  };
  const refusal = last('refusal');
  const delta = last('deltaRefusal');
  if (!refusal && !delta) return null;
  if (!refusal) return delta;
  return delta ? `${refusal}:${delta}` : refusal;
}

export { refusalWantsFull } from './full-request.js';

const FORBIDDEN = /glm|z-?ai|zhipu/iu;

/** Reviewers out for overload now: streak ≥ overload_streak_max and the last one inside overload_cool_min. */
export function overloadedNow(s: Pick<ReviewLoopState, 'overload'> & Partial<Pick<ReviewLoopState, 'picks'>>, policy: ReviewLoopPolicy, now: Date, decision: ReviewDecision): Set<Reviewer> {
  const out = new Set<Reviewer>();
  for (const [r, v] of Object.entries(s.overload)) {
    // A swap that left the loop starting nothing did harm, not good: the reviewer is back without anyone undoing it.
    if (v.swap && policy.swapNoStartMin !== undefined && now.getTime() - Date.parse(v.lastAt) >= policy.swapNoStartMin * 60_000
      && !s.picks?.some(p => p.at > v.lastAt && Date.parse(p.at) - Date.parse(v.lastAt) < policy.swapNoStartMin! * 60_000)) continue;
    if (v.streak >= policy.overloadStreakMax && now.getTime() - Date.parse(v.lastAt) < policy.overloadCoolMin * 60_000) out.add(r as Reviewer);
  }
  const usable = [...new Set([...decision.order, ...decision.fallback])].filter(r => liveReviewerKeys().includes(r) && !decision.blocked[r]);
  if (usable.length && usable.every(r => out.has(r))) {
    const oldest = usable.reduce((a, b) => Date.parse(s.overload[a]!.lastAt) <= Date.parse(s.overload[b]!.lastAt) ? a : b);
    out.delete(oldest);
  }
  return out;
}

/** All usable reviewers last answered with overload, the latest inside overload_cool_min. */
export function overloadTrial(s: Pick<ReviewLoopState, 'overload' | 'runs'>, policy: ReviewLoopPolicy, now: Date, decision: ReviewDecision): { running: boolean; cooling: boolean } | null {
  const usable = [...new Set([...decision.order, ...decision.fallback])].filter(r => liveReviewerKeys().includes(r) && !decision.blocked[r]);
  if (!usable.length || !usable.every(r => s.overload[r] && !s.overload[r]!.swap && s.overload[r]!.streak >= policy.overloadStreakMax)) return null;
  const last = Math.max(...Object.values(s.overload).filter(row => !row.swap && row.streak > 0).map(row => Date.parse(row.lastAt)));
  // A trial that keeps failing renews the time, so only a quiet spell ends the one-at-a-time rule.
  if (now.getTime() - last >= policy.overloadCoolMin * 60_000) return null;
  return { running: s.runs.length > 0, cooling: now.getTime() - last < (policy.overloadTrialMin ?? 0) * 60_000 };
}

export function trialHold(trial: { running: boolean; cooling: boolean } | null | undefined, started = false): string | null {
  if (!trial) return null;
  if (trial.running || started) return 'already running';
  if (trial.cooling) return 'cooling down';
  return null;
}

export interface ReviewerPick { readonly reviewer: Reviewer | null; readonly line: string; readonly trial?: { running: boolean; cooling: boolean } | null }
/** The mix decision (sticky by PR · blocked halves) minus reviewers out for overload. Both halves out → grok when the decision
 *  allows it (usage under its cap) and grok did not overload too; else none (→ 판정국 delta-waiver card). Never GLM. */
export function pickReviewer(d: ReviewDecision, overloaded: ReadonlySet<Reviewer>): ReviewerPick {
  const why = (r: Reviewer) => d.blocked[r] ?? (overloaded.has(r) ? 'overloaded' : null);
  // The decision's order (weighted reviewers, or `when_blocked` when none can run) then its usable fallbacks — first not overloaded.
  let reviewer: Reviewer | null = [...d.order, ...(d.fallback ?? [])].find(r => !why(r)) ?? null;
  const KNOWN = liveReviewerKeys();
  if (reviewer && (!KNOWN.includes(reviewer) || FORBIDDEN.test(reviewer))) reviewer = null;
  const skips = KNOWN.flatMap(r => (why(r) && r !== reviewer ? [`${r} ${why(r)}`] : []));
  return { reviewer, line: `#${d.pr} primary ${d.primary} → ${reviewer ?? 'none (판정국 delta waiver)'}${skips.length ? ` · ${skips.join(' · ')}` : ''}` };
}

export const REJECT_WHY = 'CEO 11-29 17:0x 과한 지적 리젝 — 보안 4종 실결함만 구속';
export interface Triage {
  /** clear = the round ends (no security-4 real defect) · author-card = security must-fix goes to the author (the land graph's
   *  security-finding refusal carries the card) and the next head is reviewed again. */
  readonly disposition: 'clear' | 'author-card';
  readonly must: readonly string[];
  /** Edge = FU class only: recorded, never binding, no cell (대표 11-29 «엣지 FU 도 안 만듦»). */
  readonly edge: readonly string[];
  readonly rejected: readonly { text: string; why: string }[];
  readonly pendingScenes?: readonly string[];
}
export function triageReview(r: ReviewResultView, passes?: ScenePass): Triage {
  if (r.verdict.toLowerCase() === 'fail' && r.mustFix.length > 0 && r.mustFix.every(isUnparsedFailPlaceholder)) {
    return { disposition: 'author-card', must: [...r.mustFix], edge: [...r.shouldFix], rejected: [] };
  }
  if (r.findings) {
    const must = [...new Set([...r.security, ...openCore(r).map(f => f.text)])];
    const edge = r.findings.filter(f => f.class === 'edge').map(f => f.text);
    const pendingScenes = (r.edgeRecipes ?? []).filter(recipe => passes?.(recipe.scene) !== true).map(recipe => recipe.scene);
    return { disposition: coreProofSettled(r, r.security, passes) ? 'clear' : 'author-card', must, edge, rejected: [], pendingScenes };
  }
  const must = [...r.security];
  const rejected = must.length ? [] : r.mustFix.map(text => ({ text: text.slice(0, 200), why: REJECT_WHY }));
  const edge = [...(must.length ? r.mustFix : []), ...r.shouldFix].map(t => t.slice(0, 200));
  return { disposition: must.length ? 'author-card' : 'clear', must, edge, rejected };
}
/** The land graph clears a security-4 PR on a PASS/WARN review; a clear triage of any other verdict needs the triage file. */
export const verdictClears = (verdict: string): boolean => ['pass', 'warn'].includes(verdict.toLowerCase());

export type Step =
  | { readonly action: 'review'; readonly target: string; readonly pr: number; readonly head: string; readonly reviewer: Reviewer; readonly why: string; readonly scope?: string; readonly trainRepo?: string }
  | { readonly action: 'settle'; readonly target: string; readonly run: RunRow; readonly state: Exclude<RunState, 'running'>; readonly why: string }
  // REVIEW-LOOP-CLEAR-STALE: a completed review of the waiting head that no run of this loop owns (a scale-out capsule on another
  // host · a hand's `eln self review` · a run row lost across a restart) and that has no settle record yet — settled from the result
  // file alone (no slot to release · no overload streak to touch). Before this, such a result kept the PR at review-required forever
  // (hasResult skipped the review, nothing settled it) and people moved the old review file aside to force a fresh review.
  | { readonly action: 'settle'; readonly target: string; readonly adopted: true; readonly pr: number; readonly head: string; readonly state: 'done'; readonly why: string }
  | { readonly action: 'waiver-card'; readonly target: string; readonly pr: number; readonly head: string; readonly why: string }
  // TRAIN-REVIEW-SELF-DISPATCH: the review door refuses this head over the r5 cap and the PR is not on the OP allow list — one line to
  // the L0 (OP) per head, no dispatch (a dispatch would only be refused again).
  // REVIEW-LOOP-HOL-ROUND-CAP: `route` = where the one line goes — `repair` = the PR's rework path (a LAND-REPAIR cell · open PR) ·
  // `supervisor` = the L0 (a landed head · or the door's prediction with no refusal yet). Absent = supervisor (old steps).
  | { readonly action: 'over-cap-note'; readonly target: string; readonly pr: number; readonly head: string; readonly why: string; readonly route?: 'repair' | 'supervisor' };

export interface PlanInput {
  readonly waits: readonly ReviewWait[];
  /** The order the waits are looked at, asked again after each one: `started` says whether a wait took a place. Absent = as in `waits`. */
  readonly order?: (started: (w: ReviewWait) => boolean) => Iterable<ReviewWait>;
  readonly now: Date;
  readonly state: ReviewLoopState;
  /** Each current run's state this tick (runKey → state). */
  readonly runStates: ReadonlyMap<string, RunState>;
  /** A saved completed review exists for this head (the land graph will read it on its next tick). */
  readonly hasResult: (pr: number, head: string) => boolean;
  /** Compare heads through the shared receipt identity; false includes an unmeasured identity. */
  readonly sameIdentity?: (pr: number, oldHead: string, newHead: string, verdict?: string, repo?: string) => boolean;
  readonly identityKey?: (pr: number, head: string, repo?: string) => string | null;
  /** Free review slots now (cap − occupied in the slot ledger) · null = unknown → no new review (fail closed). */
  readonly free: number | null;
  /** The pick for a waiting PR (the wait carries the scope — the live side reads the author's families for independence). */
  readonly decide: (pr: number, wait: ReviewWait) => ReviewerPick;
  readonly policy: ReviewLoopPolicy;
  /** TRAIN-REVIEW-SELF-DISPATCH: why the review door would refuse this head over its round cap with no OP grant (null = it would run). */
  readonly overCap?: (pr: number, head: string) => string | null;
}
export interface HeldWait { readonly target: string; readonly pr: number; readonly why: string }
export interface RetryReset { readonly target: string; readonly count: number; readonly reason: 'legacy-counter' | 'train-reask' | 'expired'
  /** The failure time the plan saw (compare-and-set: a newer failure recorded since the plan is never wiped). */
  readonly failedAt?: string }
export interface Plan { readonly retryResets: RetryReset[]; readonly steps: Step[]; readonly waiting: number; readonly lines: string[]; readonly incidents: { key: string; detail: string }[]; readonly held: readonly HeldWait[]
  /** REVIEW-WAIT-COUNT-MISMATCH: the waits held ONLY for a free slot (reviewable supply · `since` each) — the rest of `waiting` is
   *  blocked by this loop's own rule (capped · over-cap · retries exhausted · no reviewer) and is not review supply. */
  readonly slotWaits: readonly { pr: number; head: string; since: string }[]
  /** REVIEW-WAITING-STUCK-SPLIT (12-16 measured: #42643 landed 02:18Z · its post-land security-4 ask spent 3/3 same-head runs with no
   *  result by 05:34Z → held «새 diff 전까지 0» · a landed head never gets a new diff, so review_waiting 1 breached its ≤0 goal for 3h
   *  with 0 actions possible). The waits held at `same_head_run_max`: no review can start on them until a new PR-own diff or a human
   *  — counted apart from review_waiting (the loop's own reviewable demand), still listed as held subjects with their incident. */
  readonly stuck?: readonly { target: string; pr: number; head: string; why: string }[] }

/** Classify a retry budget using the same reset policy as dispatch. */
export function classifyReviewRetry(count: number, lastFailure: string | undefined, trainAskedAt: string | undefined, now: Date, policy: Pick<ReviewLoopPolicy, 'retryMax' | 'retryExpireMin'>): { exhausted: boolean; resetReason: RetryReset['reason'] | null } {
  const failedAt = Date.parse(lastFailure ?? '');
  const overLimit = count > policy.retryMax;
  const resetReason = count > 0 && !Number.isFinite(failedAt) ? 'legacy-counter'
    : overLimit && Date.parse(trainAskedAt ?? '') > failedAt ? 'train-reask'
    : overLimit && now.getTime() - failedAt >= policy.retryExpireMin * 60_000 ? 'expired'
    : null;
  return { exhausted: overLimit && !resetReason, resetReason };
}

export function planReviewTick(i: PlanInput): Plan {
  const steps: Step[] = []; const lines: string[] = []; const incidents: { key: string; detail: string }[] = []; const held: HeldWait[] = [];
  const key = (pr: number, head: string, repo?: string) => runKey(pr, head, i.identityKey?.(pr, head, repo));
  const retryResets: RetryReset[] = [];
  for (const run of i.state.runs) {
    const st = i.runStates.get(runKey(run.pr, run.head)) ?? 'running';
    // #43802 r4: a run recorded before identity keys (no runKey) settles under its head key — the same key the loop body compares
    if (st !== 'running') steps.push({ action: 'settle', target: run.runKey ?? runKey(run.pr, run.head), run, state: st, why: `${run.reviewer} 리뷰 ${st}` });
  }
  // Running work is held per PR/head. The identity key remains useful for result adoption, but must not make one PR hold another.
  const busy = new Set(i.state.runs.map(r => runKey(r.pr, r.head)));
  // a settle releases its slot before the reviews of the same tick acquire (acts run in step order)
  let free = i.free === null ? 0 : i.free + steps.length; let waiting = 0;
  const slotWaits: { pr: number; head: string; since: string }[] = [];
  const stuck: { target: string; pr: number; head: string; why: string }[] = [];
  const seen: ReviewWait[] = [];
  let trialStarted = false;
  // #46492 r1 edge ②: the head each PR's train ask names — an equal-identity wait on ANOTHER head (a land row the merge could not
  // join · a cold identity memo) yields to it, and the ask itself is deduped only by a wait on its own head, whatever the order.
  const trainHead = new Map(i.waits.filter(w => w.trainAskedAt).map(w => [w.pr, w.head] as const));
  const startedWaits = new Set<ReviewWait>();
  for (const w of i.order?.(wait => startedWaits.has(wait)) ?? i.waits) {
    const k = key(w.pr, w.head, w.trainRepo);
    const same = (oldHead: string, verdict?: string) => oldHead === w.head || i.sameIdentity?.(w.pr, oldHead, w.head, verdict, w.trainRepo) === true;
    const asked = trainHead.get(w.pr);
    // #46503 r1: a non-train wait on the asked head itself also yields — else it is skipped by an older head's equal-identity settle
    // and `seen` then drops the ask on the same head (the asked head never reviewed).
    if (!w.trainAskedAt && asked !== undefined && same(asked)) continue;
    if (seen.some(previous => previous.pr === w.pr && (w.trainAskedAt ? previous.head === w.head : same(previous.head)))) continue;
    seen.push(w);
    // REVIEW-LOOP-CANDIDATES-MATCH-TRAIN-HOLD (12-15 02:20 KST: the train held 15 PRs «review pending before boarding · no clearing
    // review on this PR-own diff» and re-asked every hold backoff while this loop listed 0 candidates and counted 3 waiting — 13 of the
    // 15 had a settled FAIL on an equal-identity OLDER head, and this check skipped them silently). The train asks only when its own
    // admission (land-graph/review-hold.ts reviewAdmission) finds nothing that counts on this exact head, and that admission never
    // carries a classified (#43779 proof) review across heads. So for a train ask only a settle of THIS head answers it; any other
    // wait keeps the identity carry (one review per PR-own diff).
    const answers = (oldHead: string, verdict?: string) => w.trainAskedAt ? oldHead === w.head : same(oldHead, verdict);
    const reread = w.unknownReread === true && (i.state.unknownRereads?.[k] ?? 0) === 0;
    if (busy.has(runKey(w.pr, w.head)) || i.state.runs.some(r => r.pr === w.pr && same(r.head)) || (!reread && ((i.state.settled[k] && answers(i.state.settled[k]!.head, i.state.settled[k]!.verdict))
      || Object.values(i.state.settled).some(r => r.pr === w.pr && answers(r.head, r.verdict))))) continue;
    if (!reread && i.hasResult(w.pr, w.head)) { steps.push({ action: 'settle', target: k, adopted: true, pr: w.pr, head: w.head, state: 'done', why: `#${w.pr} @${w.head.slice(0, 12)} 같은 head 결과가 있는데 정리 기록 없음 → 정리` }); continue; }
    if (stallBudgetSpent(i.state, w.pr, w.head, i.policy, i.now)) {
      const headKey = runKey(w.pr, w.head);
      const incident = `review-loop:stalled:${headKey}`;
      const detail = `#${w.pr} @${w.head.slice(0, 12)} stalled ${i.state.stalls?.[headKey]} times. Check reviewer capacity before retrying on a new head.`;
      lines.push(detail);
      held.push({ target: k, pr: w.pr, why: detail });
      stuck.push({ target: k, pr: w.pr, head: w.head, why: detail });
      if (!i.state.incidents.includes(incident)) incidents.push({ key: incident, detail });
      waiting += 1; continue;
    }
    const count = i.state.retries[k] ?? 0;
    const { exhausted, resetReason } = classifyReviewRetry(count, i.state.retryFailedAt?.[k], w.trainAskedAt, i.now, i.policy);
    if (resetReason) retryResets.push({ target: k, count, reason: resetReason, ...(i.state.retryFailedAt?.[k] ? { failedAt: i.state.retryFailedAt[k] } : {}) });
    // REVIEW-LOOP-HOL-ROUND-CAP: the door already refused this PR-own diff over its round cap → no slot, no dispatch (the queue
    // behind it keeps moving) · one owner route per key · a new PR-own diff = a new key = reviewed again.
    const capped = i.state.capHeld?.[k] ?? Object.entries(i.state.capHeld ?? {}).find(([ck, c]) => c.pr === w.pr && (c.head === w.head || (!ck.includes('@id:') && same(c.head))))?.[1];
    // REVIEW-BUDGET-STOPS-ONE-PR: the door runs a landed head's post-check once over the cap, so an earlier refusal does not hold it.
    // A refusal of the post-check itself does.
    const postCheck = w.postLand === true && w.scope === 'core' && !capped?.postCheck;
    // A round-cap hold never expires by itself (#63388 let stall budgets and busy runs expire, not the cap): only a new PR-own diff
    // (a new key) or a person's ruling moves it. The held list goes to OP once a day (review-loop-kind · capped-daily).
    if (capped && !postCheck) {
      lines.push(`#${w.pr} @${w.head.slice(0, 12)} 리뷰 보내지 않음 — 리뷰 문이 상한으로 거절(${capped.why}) · 새 PR 고유 diff 전까지 건너뜀`);
      if (!(i.state.overCapNoted ?? []).includes(k)) steps.push({ action: 'over-cap-note', target: k, pr: w.pr, head: w.head, why: capped.why, route: w.postLand ? 'supervisor' : 'repair' });
      waiting += 1; continue;
    }
    const over = postCheck ? null : i.overCap?.(w.pr, w.head) ?? null;
    if (over) {
      lines.push(`#${w.pr} @${w.head.slice(0, 12)} 리뷰 보내지 않음 — ${over}`);
      if (!(i.state.overCapNoted ?? []).includes(k)) steps.push({ action: 'over-cap-note', target: k, pr: w.pr, head: w.head, why: over });
      waiting += 1; continue;
    }
    const spent = i.state.headRuns?.[k]?.n ?? 0;
    if (sameHeadSpent(i.state, k, i.policy.sameHeadRunMax, i.now, i.policy.retryExpireMin)) {
      const detail = `#${w.pr} @${w.head.slice(0, 12)} — 같은 head 결과 없는 실행 ${spent}회(상한 ${i.policy.sameHeadRunMax}) · 새 diff 전까지 재리뷰 0 · 리뷰어·자원 확인`;
      lines.push(detail);
      held.push({ target: k, pr: w.pr, why: detail });
      stuck.push({ target: k, pr: w.pr, head: w.head, why: detail });
      if (!i.state.incidents.includes(k)) incidents.push({ key: `review-loop:no-result:${k}`, detail });
      waiting += 1; continue;
    }
    if (exhausted) {
      const detail = `#${w.pr} @${w.head.slice(0, 12)} — 결과 없는 리뷰 ${i.state.retries[k]}회(재시도 ${i.policy.retryMax}회 뒤) · 리뷰어·자원 확인`;
      lines.push(detail);
      held.push({ target: k, pr: w.pr, why: detail });
      if (!i.state.incidents.includes(k)) incidents.push({ key: `review-loop:no-result:${k}`, detail });
      waiting += 1; continue;
    }
    // A speculative candidate must not generate waiver mail or reserve a slot while pace is blocked.
    if (w.proactive && free <= 0) {
      slotWaits.push({ pr: w.pr, head: w.head, since: w.since });
      waiting += 1; continue;
    }
    let pick: ReturnType<PlanInput['decide']>;
    try { pick = i.decide(w.pr, w); }
    catch (error) {
      const why = `#${w.pr} reviewer selection failed: ${error instanceof Error ? error.message : String(error)}`;
      lines.push(why);
      held.push({ target: k, pr: w.pr, why });
      waiting += 1; continue;
    }
    lines.push(pick.line);
    if (!pick.reviewer) {
      if (w.proactive) { waiting += 1; continue; }
      held.push({ target: k, pr: w.pr, why: pick.line || `#${w.pr} @${w.head.slice(0, 12)} 미발사: 리뷰어 없음` });
      waiting += 1; continue;
    }
    const trialReason = trialHold(pick.trial, trialStarted);
    if (trialReason) {
      const why = `#${w.pr} review waiting: all reviewers overloaded; trial ${trialReason}`;
      lines.push(why); held.push({ target: k, pr: w.pr, why }); waiting += 1; continue;
    }
    if (free <= 0) {
      const why = `#${w.pr} @${w.head.slice(0, 12)} 미발사: ${i.free === null ? '리뷰 슬롯 cap 을 읽지 못함' : '빈 슬롯 0'}`;
      lines.push(why);
      held.push({ target: k, pr: w.pr, why });
      slotWaits.push({ pr: w.pr, head: w.head, since: w.since });
      waiting += 1; continue;
    }
    free -= 1;
    if (pick.trial) trialStarted = true;
    startedWaits.add(w);
    steps.push({ action: 'review', target: k, pr: w.pr, head: w.head, reviewer: pick.reviewer, why: pick.line, ...(w.scope ? { scope: w.scope } : {}), ...(w.trainRepo ? { trainRepo: w.trainRepo } : {}) });
  }
  if (i.free === null) lines.push('리뷰 슬롯 cap 을 읽지 못함 — 새 리뷰 0 (fail closed)');
  return { steps, waiting, lines, incidents, held, retryResets, slotWaits, stuck };
}
