import { coreProofSettled, reviewScenePass } from '../../kit/review-loop/proof.js';
// TRAIN-REVIEW-SELF-DISPATCH (12-06 · P0 landing bottleneck): the land train parked security-4 heads «review gave no verdict» every
// backoff (14×/h) while Claude OP ran `elanous self review <PR>` by hand. The train ran its own blocking `self review` per car, outside
// the review slot cap and the review loop's once-per-head / retry / reviewer-mix rules, and its outcome (refused over r5 · placed and
// never back) vanished into a bare «no clearing review». The review loop (REVIEW-LOOP · graphs/loop-agents/review-loop) owns «every
// waiting head gets one review» but read only the land graph's decision rows — the train never writes those.
// Now the train ASKS, the loop DISPATCHES: one `requested` row (via land-train) in the ONE review ledger per head (idempotent — the
// ledger dedupes an ask while a request, a live run or a reviewed result exists) · the loop serves it inside its slot cap through the
// existing review door (`eln self review <PR>` · remote placement) · the next backoff tick reads the result (reviewHoldOf).
//
// 세 얼굴: 관측 = the review ledger entry of this PR×head (state · reviewer · failure reason) ⊕ the train ledger row
//          `train.review-dispatch` / 판단 근거 = the review ledger projection (no second reader) / 수복과 인계 = the hold reason names the
//          state (asked · in flight · ran without a verdict + why) · retries, over-cap (→ one OP line) and waiver cards = REVIEW-LOOP.
import { projectReviewLedger, requestReview, reviewSubject, type ReviewIo, type ReviewLedgerProjection } from '../../kit/stage-ledger/review.js';
import type { ReviewAdmission } from '../review-hold.js';
import { REVIEWER_SUPPLY_EMPTY, type ReviewResult } from './body.js';

export type TrainReviewDispatchState = 'asked' | 'queued' | 'in-flight' | 'no-verdict' | 'result' | 'unwritable';
export interface TrainReviewDispatch { readonly state: TrainReviewDispatchState; readonly line: string }

export const TRAIN_REVIEW_ACTOR = 'LAND-TRAIN';

/** Ask REVIEW-LOOP for one review of pr@head (or say where the ask stands) — never a second dispatch for the same head. */
export function dispatchTrainReview(io: ReviewIo | null, pr: number, head: string, now: Date = new Date(), opts: { refreshAfterMs?: number; trainRepo?: string } = {}): TrainReviewDispatch {
  if (!io) return { state: 'unwritable', line: 'review ledger policy unreadable — review not requested (REVIEW-LOOP cannot see this head)' };
  const read = io.store.read();
  if (!read.ok) return { state: 'unwritable', line: `review ledger unreadable — review not requested (${read.error ?? 'read failed'})` };
  const before = projectReviewLedger(read.rows).entries.get(reviewSubject(pr, head));
  const r = requestReview(io, { pr, head, actor: TRAIN_REVIEW_ACTOR, via: 'land-train', reason: 'land-train security-4 hold · no clearing review on this head', ...(opts.refreshAfterMs !== undefined ? { refreshAfterMs: opts.refreshAfterMs } : {}), ...(opts.trainRepo ? { trainRepo: opts.trainRepo } : {}) }, now);
  if (!r.ok) return { state: 'unwritable', line: `review not requested — ${r.reason}` };
  const e = r.entry;
  if (!r.deduped) {
    if (before?.state === 'requested') return { state: 'queued', line: `review request refreshed (first asked ${before.requestedAt}) — still waiting for a REVIEW-LOOP slot` };
    return before && before.state === 'result' && !before.reviewed
      ? { state: 'no-verdict', line: `review ran without a verdict (${before.failureReason ?? 'no reason'}) — asked REVIEW-LOOP again (its retry/over-cap rules decide)` }
      : { state: 'asked', line: 'review requested from REVIEW-LOOP (one per head · its slot cap) — read back next backoff' };
  }
  if (e.state === 'assigned' || e.state === 'running') return { state: 'in-flight', line: `review in flight on this head (REVIEW-LOOP · ${e.reviewer ?? '?'} since ${e.startedAt ?? e.updatedAt})` };
  if (e.state === 'requested') return { state: 'queued', line: `review requested ${e.requestedAt} — waiting for a REVIEW-LOOP slot` };
  if (!e.reviewed) return { state: 'no-verdict', line: `review ran without a verdict (${e.failureReason ?? 'no reason'}) — REVIEW-LOOP retry/over-cap rules decide` };
  return { state: 'result', line: `review result on the ledger (${e.verdict ?? '?'} by ${e.reviewer ?? '?'}) — no clearing review file on this head yet` };
}

/** The train's review verdict for one car — the wiring the live port runs, kept pure so the request path is tested in isolation.
 *  #43148 review: a «no reviewer in any tier» pre-check returned BEFORE the ask, so REVIEW-LOOP never saw the head and could not card
 *  it. Reviewer choice and reviewer shortage are REVIEW-LOOP's (pick · waiver card · wait): the ask is written whatever the supply;
 *  the supply line only names the hold (reviewer-supply-empty → the train's supply row). */
export function trainReviewVerdict(i: {
  readonly admission: ReviewAdmission | null;
  readonly terra: { readonly securityFindings: readonly string[]; readonly mustFix?: readonly string[] } | null;
  /** The mix's «no usable reviewer in any tier» line (null = a reviewer exists, or the decision was unreadable). */
  readonly supplyEmpty: string | null;
  readonly dispatch: () => TrainReviewDispatch;
  readonly record: (d: TrainReviewDispatch) => void;
}): ReviewResult {
  const securityFindings = (i.terra?.securityFindings ?? []).filter(Boolean);
  const findings = [...(i.terra?.mustFix ?? [])];
  const rh = i.admission;
  if (!rh) return { verdict: 'none', securityFindings, findings: ['PR unreadable after review'] };
  if (rh.admit) return { verdict: 'PASS', securityFindings, findings };
  if (rh.cls === 'review-required' || rh.cls === 'receipt-security-repair') {
    const disp = i.dispatch();
    i.record(disp);
    const lead = i.supplyEmpty && disp.state !== 'no-verdict' ? `${REVIEWER_SUPPLY_EMPTY}: ${i.supplyEmpty} · ${disp.line}`.slice(0, 300) : disp.line;
    return { verdict: 'none', securityFindings, findings: [lead, rh.why, ...findings] };
  }
  return { verdict: 'FAIL', securityFindings, findings: [rh.why, ...findings] };
}

/** TRAIN-REVIEW-READBACK-EARLY (12-07 00:3x P0 · lands 3/h): a held security-4 car waited its full hold backoff (600 s) after its review
 *  had settled. «Settled» on the ONE review ledger = the latest reviewed result on this exact head is one the train's admission
 *  (review-hold.ts) clears: a PASS/WARN, or a FAIL whose triage cleared it (disposition clear · no must · no security finding — the
 *  REVIEW-LOOP settle row; the review door's own FAIL row still carries its mustFix). Never by `via` (#43181 review: the door writes
 *  `via: review-loop` for a loop-spawned review before triage · a consumed row rewrites via). Anything else keeps the backoff. */
export function reviewSettledOn(proj: Pick<ReviewLedgerProjection, 'entries'>, pr: number, head: string,
  same?: (oldHead: string, newHead: string, verdict: string | undefined) => boolean): boolean {
  const settled = (e: NonNullable<ReturnType<typeof proj.entries.get>>): boolean => {
    if ((e.state !== 'result' && e.state !== 'consumed') || !e.reviewed) return false;
    // #43779: a classified review settles only with its same-head core proof (the proof of the head that review measured).
    if (e.findings) return coreProofSettled(e, e.securityFindings, reviewScenePass(pr, e.head));
    if (['pass', 'warn'].includes((e.verdict ?? '').toLowerCase())) return true;
    return e.disposition === 'clear' && e.must.length === 0 && e.securityFindings.length === 0;
  };
  const done = (e: NonNullable<ReturnType<typeof proj.entries.get>>): boolean => e.reviewed && (e.state === 'result' || e.state === 'consumed');
  // #43802 review r1·r2: the NEWEST finished review among this head and its same-identity heads decides — a later PASS clears an older
  // FAIL and a later FAIL (on any same-identity head) reopens an older PASS, symmetrically. Without `same` only this head counts.
  const at = (e: NonNullable<ReturnType<typeof proj.entries.get>>): number => Date.parse(e.finishedAt ?? e.updatedAt) || 0;
  const newest = [...proj.entries.values()]
    .filter(e => e.pr === pr && done(e) && (e.head === head || (!!same && same(e.head, head, e.verdict ?? undefined))))
    .sort((x, y) => at(y) - at(x) || Number(y.head === head) - Number(x.head === head))[0];
  if (newest) return settled(newest);
  return false;
}
