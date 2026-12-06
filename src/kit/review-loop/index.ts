// kit/review-loop — JUD-LOOP-REVIEW (대표 11-30 18:4x «네» · 판정국 루프화 · REVIEW-1 탭 흡수). Pure decisions of the review loop:
// which review-required PRs to review this tick (inside the review slot cap), which reviewer (the ONE review mix —
// graphs/policies/review-mix.yaml · kit/review-mix decideReviewer — minus a reviewer that overloaded overload_streak_max times in a
// row), what a finished run means (done · overload · failed · stalled) and how a review result is triaged (보안 4종 실결함만 구속 ·
// 과한 지적 리젝 — 대표 11-29 17:0x). IO lives in src/loop-agent/v3/review-loop-kind.ts.
//
// 세 얼굴: 관측 = the land graph's review-required rows ⊕ the slot ledger ⊕ <home>/review-loop.json (runs · overload streaks ·
//          retries · verdict rows) / 판단 근거 = review-mix.yaml ⊕ the agent.yaml policies / 수복과 인계 = overload ×N → the other
//          half · both halves out → grok (usage < cap) · grok out too → one 판정국 delta-waiver card to the L0 (JUD) · no result
//          past no_result_min → stop that run, retry once · again → incident to the L0. GLM is never a reviewer (refused here too).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REVIEWERS, type ReviewDecision, type Reviewer } from '../review-mix/index.js';
import type { ReviewLedgerProjection } from '../stage-ledger/review.js';

export { REVIEW_LOOP_POLICY_NAMES } from './policy-names.js';

export interface ReviewLoopPolicy {
  readonly overloadStreakMax: number;
  readonly overloadCoolMin: number;
  readonly noResultMin: number;
  readonly retryMax: number;
  readonly reviewWaitingMax: number;
  /** TRAIN-REVIEW-SELF-DISPATCH: a land-train request older than this (first asked) is no longer served (the train re-asks while it
   *  still holds the head · a forgotten head never draws a review). */
  readonly trainRequestMaxAgeMin: number;
}
export function reviewLoopPolicy(pn: (name: string) => number): ReviewLoopPolicy {
  return { overloadStreakMax: pn('overload_streak_max'), overloadCoolMin: pn('overload_cool_min'), noResultMin: pn('no_result_min'),
    retryMax: pn('retry_max'), reviewWaitingMax: pn('review_waiting_max'), trainRequestMaxAgeMin: pn('train_request_max_age_min') };
}

/** A PR the land graph holds at `review-required` (security-4 path · no clear review on this head) — or (JUD-KINGDOM-LOOP-TAKEOVER)
 *  a landed head the judge butler asked a security-only judgment for (`scope: security-4` · `cell` = the cell it judges). */
export interface ReviewWait { readonly pr: number; readonly head: string; readonly since: string; readonly scope?: string; readonly cell?: string }

/** JUD-KINGDOM-LOOP-TAKEOVER: the judge butler's security-only requests in the ONE review ledger (scope security-4) that still need a
 *  review — requested, or a result that reviewed nothing (failed · overload: the loop's retry/overload rules bound them) — oldest first. */
export function judgeRequestWaits(proj: Pick<ReviewLedgerProjection, 'list'>): ReviewWait[] {
  return proj.list
    .filter(e => e.scope === 'security-4' && (e.state === 'requested' || (e.state === 'result' && !e.reviewed)))
    .map(e => ({ pr: e.pr, head: e.head, since: e.requestedAt, scope: 'security-4', ...(e.cell ? { cell: e.cell } : {}) }))
    .sort((a, b) => a.since.localeCompare(b.since) || a.pr - b.pr);
}

/** TRAIN-REVIEW-SELF-DISPATCH (12-06: the land train parked security-4 heads «review gave no verdict» 14×/h and nothing reviewed them —
 *  this loop read only the land graph's decision rows, the train never writes those): the train's requests in the ONE review ledger
 *  (via `land-train`) that still need a review — requested, or a result that reviewed nothing (the loop's retry/over-cap rules bound
 *  them) — only the head the train asked for last (a superseded head is never reviewed) and only within `maxAgeMin` of the train's last ask (a held head is re-asked every hold backoff). */
export function trainRequestWaits(proj: Pick<ReviewLedgerProjection, 'list'>, nowMs: number, maxAgeMin: number): ReviewWait[] {
  // TRAIN-REVIEW-ASK-ORDER: «asked by the train» and «when» come from the train's own ask rows (trainAskedAt) — never from the
  // entry's last writer or updatedAt (a review-loop result row changes both, and an older head's late result hid the newer ask).
  const train = proj.list.filter(e => typeof e.trainAskedAt === 'string');
  const lastAsked = new Map<number, { head: string; at: string }>();
  for (const e of train) { const cur = lastAsked.get(e.pr); if (!cur || e.trainAskedAt! > cur.at) lastAsked.set(e.pr, { head: e.head, at: e.trainAskedAt! }); }
  return train
    .filter(e => e.state === 'requested' || (e.state === 'result' && !e.reviewed))
    .filter(e => lastAsked.get(e.pr)?.head === e.head)
    .filter(e => { const t = Date.parse(e.trainAskedAt!); return Number.isFinite(t) && nowMs - t <= maxAgeMin * 60_000; })
    .map(e => ({ pr: e.pr, head: e.head, since: e.requestedAt }))
    .sort((a, b) => a.since.localeCompare(b.since) || a.pr - b.pr);
}

/** Land-graph waits ⊕ judge requests, one per PR×head (the land graph's row first — the same review serves both · a judge request on
 *  the same PR×head lends its scope/cell, so the run still carries the security-only instruction). */
export function mergeWaits(land: readonly ReviewWait[], judge: readonly ReviewWait[]): ReviewWait[] {
  const byKey = new Map(judge.map(w => [runKey(w.pr, w.head), w] as const));
  const merged = land.map(w => { const j = byKey.get(runKey(w.pr, w.head)); return j?.scope ? { ...w, scope: j.scope, ...(j.cell ? { cell: j.cell } : {}) } : w; });
  const seen = new Set(land.map(w => runKey(w.pr, w.head)));
  return [...merged, ...judge.filter(w => !seen.has(runKey(w.pr, w.head)))];
}

/** The land graph ledger rows → the PRs whose LATEST decision is review-required (same head), oldest wait first. */
export function reviewWaitsFromLedger(rows: ReadonlyArray<{ at?: string; pr?: number; head?: string; event?: string; cls?: string }>): ReviewWait[] {
  const latest = new Map<number, { at: string; head: string; cls: string }>();
  const since = new Map<string, string>();
  for (const r of rows) {
    if (r.event !== 'decision' || typeof r.pr !== 'number' || typeof r.head !== 'string' || typeof r.at !== 'string') continue;
    latest.set(r.pr, { at: r.at, head: r.head, cls: r.cls ?? '' });
    const k = `${r.pr}@${r.head}`;
    if (r.cls === 'review-required' && !since.has(k)) since.set(k, r.at);
  }
  return [...latest.entries()].filter(([, v]) => v.cls === 'review-required')
    .map(([pr, v]) => ({ pr, head: v.head, since: since.get(`${pr}@${v.head}`) ?? v.at }))
    .sort((a, b) => a.since.localeCompare(b.since) || a.pr - b.pr);
}

export const runKey = (pr: number, head: string): string => `${pr}@${head.slice(0, 12)}`;

export interface RunRow {
  readonly pr: number; readonly head: string; readonly reviewer: Reviewer;
  readonly token: string | null; readonly pid: number | null; readonly startedAt: string; readonly attempt: number; readonly log: string;
  /** JUD-KINGDOM-LOOP-TAKEOVER: a security-only judgment for the judge butler. */
  readonly scope?: string;
  /** REVIEW-REFUSAL-NOT-REVIEWER: this run was started `--full` (after a delta-base-invalid refusal) — never twice in a row. */
  readonly full?: boolean;
}
export interface VerdictRow {
  readonly at: string; readonly pr: number; readonly head: string; readonly reviewer: string; readonly verdict: string;
  readonly disposition: Triage['disposition']; readonly must: readonly string[]; readonly edge: readonly string[]; readonly rejected: readonly { text: string; why: string }[];
}
export interface ReviewLoopState {
  v: 1;
  runs: RunRow[];
  /** Consecutive overloads per reviewer (a completed review by that reviewer resets it). */
  overload: Record<string, { streak: number; lastAt: string }>;
  /** Runs that ended without a result (stalled · failed) per pr@head12 — retry_max bounds them. */
  retries: Record<string, number>;
  /** Settled pr@head12 → the verdict row (the round ended: clear, or must-fix to the author). */
  settled: Record<string, VerdictRow>;
  /** Incidents opened for a pr@head12 (one per run key). */
  incidents: string[];
  /** Delta-waiver cards sent (pr@head12 · one per head). */
  waived: string[];
  /** REVIEW-REFUSAL-NOT-REVIEWER: pr@head12 whose last run was refused `delta-base-invalid` → the next run adds `--full`. */
  fullNext?: string[];
  /** TRAIN-REVIEW-SELF-DISPATCH: pr@head12 whose review the door refuses over the r5 cap without an OP allow-list grant — one OP line
   *  each, never a dispatch. */
  overCapNoted?: string[];
  /** Picks this agent made (reviewer per run · the GLM-0 proof reads it). */
  picks: { at: string; pr: number; reviewer: string }[];
  kpi?: { review_waiting: number; running: number; cap: number | null };
}
export const emptyReviewLoopState = (): ReviewLoopState => ({ v: 1, runs: [], overload: {}, retries: {}, settled: {}, incidents: [], waived: [], picks: [] });
export const reviewLoopStatePath = (home: string): string => join(home, 'review-loop.json');
export function readReviewLoopState(home: string): ReviewLoopState {
  try {
    const d = JSON.parse(readFileSync(reviewLoopStatePath(home), 'utf8')) as Partial<ReviewLoopState>;
    return { ...emptyReviewLoopState(), ...d, v: 1 };
  } catch { return emptyReviewLoopState(); }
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

/** What a saved review result says (review-results/pr-<PR>-<head12>.json · a completed review only). */
export interface ReviewResultView {
  readonly verdict: string; readonly reviewer: string;
  /** Security-4 findings (structured securityFindings · securityClass · security-4 category findings without disposition). */
  readonly security: readonly string[];
  readonly mustFix: readonly string[]; readonly shouldFix: readonly string[];
}

/** «Provider said: too many at once» — the only failure that moves a PR off its sticky reviewer. */
export const OVERLOAD_RE = /overload|rate[ _-]?limit|too many requests|\b429\b|\b529\b|at capacity|usage limit|quota exceeded/iu;

export type RunState = 'running' | 'done' | 'overload' | 'failed' | 'stalled';
export function runState(run: RunRow, o: { alive: boolean; result: ReviewResultView | null; logTail: string; now: Date; policy: ReviewLoopPolicy }): RunState {
  if (o.result) return 'done';
  if (o.alive) return o.now.getTime() - Date.parse(run.startedAt) >= o.policy.noResultMin * 60_000 ? 'stalled' : 'running';
  return OVERLOAD_RE.test(o.logTail) ? 'overload' : 'failed';
}

/** Why a run ended with no result, from its own output (the `self review --json` line's `failureReason`) — the ledger keeps the
 *  real cause (agy «Authentication required» · «ACP handshake timeout (60000ms)») instead of the bare state (REVIEW-FAILURE-REASON ·
 *  12-02 «failed=failed» hid two different gemini-acp faults). Last occurrence wins · one line · ≤ 200 chars · null = none found. */
export function failureReasonFromLog(logTail: string): string | null {
  let last: string | null = null;
  for (const m of logTail.matchAll(/"failureReason"\s*:\s*("(?:[^"\\]|\\.)*")/gu)) {
    try { const v = JSON.parse(m[1]!) as unknown; if (typeof v === 'string' && v.trim()) last = v; } catch { /* a cut string: skip */ }
  }
  if (last === null) { const r = refusalFromLog(logTail); return r ? `refused: ${r}` : null; }
  return last.replace(/\s+/gu, ' ').trim().slice(0, 200);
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
  if (!refusal) return null;
  const delta = last('deltaRefusal');
  return delta ? `${refusal}:${delta}` : refusal;
}

/** A refusal the next run clears by itself with `--full` (the refusal text names it: «전체 검사가 필요하면 --full»). */
export const refusalWantsFull = (refusal: string | null): boolean => refusal !== null && refusal.startsWith('delta-base-invalid');

const FORBIDDEN = /glm|z-?ai|zhipu/iu;
const KNOWN: readonly Reviewer[] = REVIEWERS;

/** Reviewers out for overload now: streak ≥ overload_streak_max and the last one inside overload_cool_min. */
export function overloadedNow(s: Pick<ReviewLoopState, 'overload'>, policy: ReviewLoopPolicy, now: Date): Set<Reviewer> {
  const out = new Set<Reviewer>();
  for (const [r, v] of Object.entries(s.overload)) {
    if (v.streak >= policy.overloadStreakMax && now.getTime() - Date.parse(v.lastAt) < policy.overloadCoolMin * 60_000) out.add(r as Reviewer);
  }
  return out;
}

export interface ReviewerPick { readonly reviewer: Reviewer | null; readonly line: string }
/** The mix decision (sticky by PR · blocked halves) minus reviewers out for overload. Both halves out → grok when the decision
 *  allows it (usage under its cap) and grok did not overload too; else none (→ 판정국 delta-waiver card). Never GLM. */
export function pickReviewer(d: ReviewDecision, overloaded: ReadonlySet<Reviewer>): ReviewerPick {
  const why = (r: Reviewer) => d.blocked[r] ?? (overloaded.has(r) ? 'overloaded' : null);
  // The decision's order (weighted reviewers, or `when_blocked` when none can run) then its usable fallbacks — first not overloaded.
  let reviewer: Reviewer | null = [...d.order, ...(d.fallback ?? [])].find(r => !why(r)) ?? null;
  if (reviewer && (!KNOWN.includes(reviewer) || FORBIDDEN.test(reviewer))) reviewer = null;
  const skips = REVIEWERS.flatMap(r => (why(r) && r !== reviewer ? [`${r} ${why(r)}`] : []));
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
}
export function triageReview(r: ReviewResultView): Triage {
  const must = [...r.security];
  const rejected = must.length ? [] : r.mustFix.map(text => ({ text: text.slice(0, 200), why: REJECT_WHY }));
  const edge = [...(must.length ? r.mustFix : []), ...r.shouldFix].map(t => t.slice(0, 200));
  return { disposition: must.length ? 'author-card' : 'clear', must, edge, rejected };
}
/** The land graph clears a security-4 PR on a PASS/WARN review; a clear triage of any other verdict needs the triage file. */
export const verdictClears = (verdict: string): boolean => ['pass', 'warn'].includes(verdict.toLowerCase());

export type Step =
  | { readonly action: 'review'; readonly target: string; readonly pr: number; readonly head: string; readonly reviewer: Reviewer; readonly why: string; readonly scope?: string }
  | { readonly action: 'settle'; readonly target: string; readonly run: RunRow; readonly state: Exclude<RunState, 'running'>; readonly why: string }
  // REVIEW-LOOP-CLEAR-STALE: a completed review of the waiting head that no run of this loop owns (a scale-out capsule on another
  // host · a hand's `eln self review` · a run row lost across a restart) and that has no settle record yet — settled from the result
  // file alone (no slot to release · no overload streak to touch). Before this, such a result kept the PR at review-required forever
  // (hasResult skipped the review, nothing settled it) and people moved the old review file aside to force a fresh review.
  | { readonly action: 'settle'; readonly target: string; readonly adopted: true; readonly pr: number; readonly head: string; readonly state: 'done'; readonly why: string }
  | { readonly action: 'waiver-card'; readonly target: string; readonly pr: number; readonly head: string; readonly why: string }
  // TRAIN-REVIEW-SELF-DISPATCH: the review door refuses this head over the r5 cap and the PR is not on the OP allow list — one line to
  // the L0 (OP) per head, no dispatch (a dispatch would only be refused again).
  | { readonly action: 'over-cap-note'; readonly target: string; readonly pr: number; readonly head: string; readonly why: string };

export interface PlanInput {
  readonly waits: readonly ReviewWait[];
  readonly state: ReviewLoopState;
  /** Each current run's state this tick (runKey → state). */
  readonly runStates: ReadonlyMap<string, RunState>;
  /** A saved completed review exists for this head (the land graph will read it on its next tick). */
  readonly hasResult: (pr: number, head: string) => boolean;
  /** Free review slots now (cap − occupied in the slot ledger) · null = unknown → no new review (fail closed). */
  readonly free: number | null;
  /** The pick for a waiting PR (the wait carries the scope — the live side reads the author's families for independence). */
  readonly decide: (pr: number, wait: ReviewWait) => ReviewerPick;
  readonly policy: ReviewLoopPolicy;
  /** TRAIN-REVIEW-SELF-DISPATCH: why the review door would refuse this head over its round cap with no OP grant (null = it would run). */
  readonly overCap?: (pr: number, head: string) => string | null;
}
export interface HeldWait { readonly target: string; readonly pr: number; readonly why: string }
export interface Plan { readonly steps: Step[]; readonly waiting: number; readonly lines: string[]; readonly incidents: { key: string; detail: string }[]; readonly held: readonly HeldWait[] }

export function planReviewTick(i: PlanInput): Plan {
  const steps: Step[] = []; const lines: string[] = []; const incidents: { key: string; detail: string }[] = []; const held: HeldWait[] = [];
  for (const run of i.state.runs) {
    const st = i.runStates.get(runKey(run.pr, run.head)) ?? 'running';
    if (st !== 'running') steps.push({ action: 'settle', target: runKey(run.pr, run.head), run, state: st, why: `${run.reviewer} 리뷰 ${st}` });
  }
  const busy = new Set(i.state.runs.map(r => runKey(r.pr, r.head)));
  // a settle releases its slot before the reviews of the same tick acquire (acts run in step order)
  let free = i.free === null ? 0 : i.free + steps.length; let waiting = 0;
  for (const w of i.waits) {
    const k = runKey(w.pr, w.head);
    if (busy.has(k) || i.state.settled[k]) continue;
    // same head only (runKey = pr@head12 of the wait's CURRENT head) — a result of an older head is never applied to the new one
    if (i.hasResult(w.pr, w.head)) { steps.push({ action: 'settle', target: k, adopted: true, pr: w.pr, head: w.head, state: 'done', why: `#${w.pr} @${w.head.slice(0, 12)} 같은 head 결과가 있는데 정리 기록 없음 → 정리` }); continue; }
    const over = i.overCap?.(w.pr, w.head) ?? null;
    if (over) {
      lines.push(`#${w.pr} @${w.head.slice(0, 12)} 리뷰 보내지 않음 — ${over}`);
      if (!(i.state.overCapNoted ?? []).includes(k)) steps.push({ action: 'over-cap-note', target: k, pr: w.pr, head: w.head, why: over });
      waiting += 1; continue;
    }
    if ((i.state.retries[k] ?? 0) > i.policy.retryMax) {
      const detail = `#${w.pr} @${w.head.slice(0, 12)} — 결과 없는 리뷰 ${i.state.retries[k]}회(재시도 ${i.policy.retryMax}회 뒤) · 리뷰어·자원 확인`;
      lines.push(detail);
      held.push({ target: k, pr: w.pr, why: detail });
      if (!i.state.incidents.includes(k)) incidents.push({ key: `review-loop:no-result:${k}`, detail });
      waiting += 1; continue;
    }
    const pick = i.decide(w.pr, w);
    lines.push(pick.line);
    if (!pick.reviewer) {
      if (!i.state.waived.includes(k)) steps.push({ action: 'waiver-card', target: k, pr: w.pr, head: w.head, why: pick.line });
      else held.push({ target: k, pr: w.pr, why: pick.line || `#${w.pr} @${w.head.slice(0, 12)} 미발사: 리뷰어 없음` });
      waiting += 1; continue;
    }
    if (free <= 0) {
      const why = `#${w.pr} @${w.head.slice(0, 12)} 미발사: ${i.free === null ? '리뷰 슬롯 cap 을 읽지 못함' : '빈 슬롯 0'}`;
      lines.push(why);
      held.push({ target: k, pr: w.pr, why });
      waiting += 1; continue;
    }
    free -= 1;
    steps.push({ action: 'review', target: k, pr: w.pr, head: w.head, reviewer: pick.reviewer, why: pick.line, ...(w.scope ? { scope: w.scope } : {}) });
  }
  if (i.free === null) lines.push('리뷰 슬롯 cap 을 읽지 못함 — 새 리뷰 0 (fail closed)');
  return { steps, waiting, lines, incidents, held };
}
