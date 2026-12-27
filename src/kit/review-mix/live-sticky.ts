import { ranOutOfTime, reviewersOf, type ReviewMixPolicy, type Reviewer, type StickyReview } from './index.js';
import type { StageRow } from '../stage-ledger/index.js';
import { matchesNonReviewerReason, REFUSAL_REASON_RE } from './live-failures.js';

const REASSIGNED = 'reviewer-reassigned';
const REASSIGNMENT_ATTEMPT = 'reviewer-reassignment-attempt';
export type ReassignmentState = 'pending' | 'started' | 'refused' | 'abandoned';
export interface ReassignmentRemote { readonly host: string; readonly outboxId: string }
type ReassignmentReplay = 'pending' | 'started' | 'abandoned' | 'unreadable' | undefined;

function replayState(attempts: Iterable<StageRow>, attemptId: string): ReassignmentReplay {
  const rows = [...attempts];
  if (rows.some(row => row.meta?.state === 'pending')) return 'pending';
  if (rows.some(row => row.meta?.attemptId === attemptId && row.meta.state === 'started')) return 'started';
  if (rows.some(row => row.meta?.attemptId === attemptId && row.meta.state === 'abandoned')) return 'abandoned';
  return undefined;
}

function reassignmentAttempts(rows: readonly StageRow[], pr: number) {
  const attempts = new Map<string, StageRow>();
  for (const row of rows) {
    if (row.phase === 'event' && Number(row.meta?.pr) === pr && typeof row.meta?.attemptId === 'string' &&
        (row.meta.kind === REASSIGNED || row.meta.kind === REASSIGNMENT_ATTEMPT)) {
      attempts.set(JSON.stringify([row.meta.attemptId, row.meta.reviewer]), row);
    }
  }
  return attempts;
}

export function liveStickyReassignmentState(stateRoot: string, pr: number, attemptId: string): ReassignmentReplay {
  const { fileReviewLedgerStore } = require('../stage-ledger/review.js') as typeof import('../stage-ledger/review.js');
  const read = fileReviewLedgerStore(stateRoot).read();
  if (!read.ok) return 'unreadable';
  return replayState(reassignmentAttempts(read.rows, pr).values(), attemptId);
}

function reassignmentResult(rows: readonly StageRow[], pr: number, attemptId: unknown, reviewer: unknown): StageRow | undefined {
  const runId = `${attemptId}#${reviewer}`;
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]!;
    if (row.phase === 'result' && Number(row.meta?.pr) === pr &&
        row.meta?.reviewer === reviewer && row.meta?.runId === runId) return row;
  }
  return undefined;
}

function replayReassignment(rows: readonly StageRow[], attempts: Map<string, StageRow>, pr: number, attemptId: string) {
  const state = replayState(attempts.values(), attemptId);
  if (state !== 'started') return state;
  const started = [...attempts.values()].find(row => row.meta?.state === 'started' && row.meta.attemptId === attemptId);
  return reassignmentResult(rows, pr, attemptId, started?.meta?.reviewer) ?? state;
}

/** An expired reservation gets one result check before a fresh attempt may reserve the PR. */
export async function reconcileStickyReassignment(stateRoot: string, pr: number, attemptId: string, policy: ReviewMixPolicy,
  now: Date, recover: (remote: ReassignmentRemote, run: { attemptId: string; reviewer: Reviewer }) => Promise<void>): Promise<ReassignmentReplay | StageRow> {
  const { fileReviewLedgerStore } = require('../stage-ledger/review.js') as typeof import('../stage-ledger/review.js');
  const store = fileReviewLedgerStore(stateRoot);
  const read = store.read();
  if (!read.ok) return 'unreadable';
  const attempts = reassignmentAttempts(read.rows, pr);
  const pending = [...attempts].find(([, row]) => row.meta?.state === 'pending');
  if (!pending || !policy.stickyReassign) return replayReassignment(read.rows, attempts, pr, attemptId);
  const [key, prior] = pending;
  const { expiresAt, host, outboxId, reviewer, from, why, attemptId: pendingId } = prior.meta!;
  // Rows written before the expiry was introduced use the reservation timestamp.
  const expiry = typeof expiresAt === 'number' ? expiresAt : Date.parse(prior.at) + policy.stickyReassign.pendingExpiryMin * 60_000;
  if (now.getTime() < expiry) return 'pending';
  if (!reassignmentResult(read.rows, pr, pendingId, reviewer) && typeof host === 'string' && typeof outboxId === 'string' && typeof pendingId === 'string' &&
      reviewersOf(policy).includes(reviewer as Reviewer)) {
    await recover({ host, outboxId }, { attemptId: pendingId, reviewer: reviewer as Reviewer });
  }

  return store.withLock<ReassignmentReplay | StageRow>(() => {
    const current = store.read();
    if (!current.ok) return 'unreadable';
    const latest = reassignmentAttempts(current.rows, pr);
    const row = latest.get(key);
    const result = reassignmentResult(current.rows, pr, pendingId, reviewer);
    if (row?.id !== prior.id || row.meta?.state !== 'pending') {
      return row?.meta?.state === 'started' ? result ?? 'started' : replayReassignment(current.rows, latest, pr, attemptId);
    }
    const state = result ? 'started' : 'abandoned';
    if (!recordStickyReassignment(stateRoot, pr, policy, from as Reviewer, reviewer as Reviewer,
      String(why), now, String(pendingId), state)) return 'unreadable';
    if (result) return result;
    if (pendingId === attemptId) return state;
    latest.delete(key);
    return replayReassignment(current.rows, latest, pr, attemptId);
  }, () => 'unreadable');
}

function stickyReviewFromRows(rows: readonly StageRow[], pr: number, policy: ReviewMixPolicy, now: number): StickyReview | undefined {
  if (!policy.stickyReassign) return undefined;
  const { prFailureRuns: limit, prTimeLimitRuns, prFailureCooldownMin } = policy.stickyReassign;
  const cooldownMs = prFailureCooldownMin * 60_000;
  let assigned: StageRow | undefined;
  let result: StageRow | undefined;
  let reassigned: StageRow | undefined;
  const failures: Partial<Record<Reviewer, { count: number; timeLimits: number; last: number }>> = {};
  const runs = new Set<string>();
  for (const row of rows) {
    if (Number(row.meta?.pr) !== pr) continue;
    const reviewer = row.meta?.reviewer as Reviewer;
    if (!reviewersOf(policy).includes(reviewer)) continue;
    if (row.phase === 'event' && row.meta?.kind === REASSIGNED) reassigned = row;
    if (row.phase === 'exec') assigned = row;
    if (row.phase !== 'result') continue;
    result = row;
    const runId = row.meta?.runId;
    if (typeof runId === 'string' && runId) {
      const key = `${reviewer}|${row.subject}|${runId}`;
      if (runs.has(key)) continue;
      runs.add(key);
    }
    if (row.meta?.reviewed === true && row.meta.failed !== true) {
      delete failures[reviewer];
      continue;
    }
    const reason = typeof row.meta?.failureReason === 'string' ? row.meta.failureReason : row.reason;
    if (row.meta?.overload === true || row.meta?.failed !== true || typeof row.meta.refused === 'string' ||
        REFUSAL_REASON_RE.test(reason) || matchesNonReviewerReason(reason, policy.nonReviewerReasons)) continue;
    const at = Date.parse(row.at);
    if (!Number.isFinite(at)) continue;
    const previous = failures[reviewer];
    const kept = previous && at - previous.last < cooldownMs ? previous : undefined;
    failures[reviewer] = { count: (kept?.count ?? 0) + 1, timeLimits: ranOutOfTime(reason) ? (kept?.timeLimits ?? 0) + 1 : 0, last: Math.max(at, previous?.last ?? at) };
  }
  // A fresh request/assignment must not erase the prior pin before the replacement reaches a host.
  const pin = reassigned ?? result ?? assigned;
  if (!pin) return undefined;
  const failing: Partial<Record<Reviewer, string>> = {};
  for (const reviewer of reviewersOf(policy)) {
    const failure = failures[reviewer];
    if (!failure || now - failure.last >= cooldownMs) continue;
    if (failure.count >= limit) failing[reviewer] = `PR #${pr}: ${failure.count} consecutive reviewer failures (limit ${limit})`;
    else if (failure.timeLimits >= prTimeLimitRuns) failing[reviewer] = `PR #${pr}: ran out of time ${failure.timeLimits}× in a row (limit ${prTimeLimitRuns})`;
  }
  return { subject: pin.subject, reviewer: pin.meta!.reviewer as Reviewer, failing };
}

export function liveStickyReview(stateRoot: string, pr: number, policy: ReviewMixPolicy, now = Date.now()): StickyReview | undefined {
  if (!policy.stickyReassign) return undefined;
  const { fileReviewLedgerStore } = require('../stage-ledger/review.js') as typeof import('../stage-ledger/review.js');
  const read = fileReviewLedgerStore(stateRoot).read();
  return read.ok ? stickyReviewFromRows(read.rows, pr, policy, now) : undefined;
}

/** Reserve before dispatch. Only a confirmed start changes the sticky pin. */
export function recordStickyReassignment(stateRoot: string, pr: number, policy: ReviewMixPolicy, from: Reviewer,
  reviewer: Reviewer, why: string, now: Date, attemptId: string, state: ReassignmentState, remote?: ReassignmentRemote): boolean {
  const { fileReviewLedgerStore } = require('../stage-ledger/review.js') as typeof import('../stage-ledger/review.js');
  const { requestId } = require('../stage-ledger/index.js') as typeof import('../stage-ledger/index.js');
  const store = fileReviewLedgerStore(stateRoot);
  return store.withLock(() => {
    const read = store.read();
    if (!read.ok) return false;
    const attempts = reassignmentAttempts(read.rows, pr);
    const prior = attempts.get(JSON.stringify([attemptId, reviewer]));
    if (state === 'pending') {
      if (!policy.stickyReassign || prior?.meta?.state === 'started' || [...attempts.values()].some(row =>
        row.meta?.state === 'pending' || (row.meta?.attemptId === attemptId && row.meta.state === 'abandoned'))) return false;
    } else {
      if (prior?.meta?.from !== from) return false;
      if (prior?.meta?.state === state) return true;
      if (prior?.meta?.state !== 'pending') return false;
    }
    const pin = state === 'pending' ? stickyReviewFromRows(read.rows, pr, policy, now.getTime()) : undefined;
    const subject = state === 'pending' ? (pin?.reviewer === from ? pin.subject : undefined) : prior?.subject;
    if (!subject) return false;
    const kind = state === 'started' ? REASSIGNED : REASSIGNMENT_ATTEMPT;
    return store.append({
      stage: 'review', phase: 'event', id: requestId('review', now), at: now.toISOString(),
      actor: 'SELF-REVIEW', path: 'self-review', subject,
      reason: state === 'started' ? `${kind}: ${from}→${reviewer} · ${why}` : `${kind} ${state}: ${from}→${reviewer} · ${why}`,
      meta: { kind, pr, from, reviewer, why, attemptId, state, ...remote,
        ...(state === 'pending' ? { expiresAt: now.getTime() + policy.stickyReassign!.pendingExpiryMin * 60_000 } : {}) },
    }).ok;
  }, () => false);
}

