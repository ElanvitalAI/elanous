import { failureReasonFromLog } from '../../../kit/review-loop/index.js';
import {
  fileReviewLedgerStore, loadReviewStagePolicy, recordReviewResult, type ReviewIo,
} from '../../../kit/stage-ledger/review.js';
import { dispatchTrainReview } from '../../../land-graph/train/review-dispatch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-NO-RUN-REASON-REQUIRED-1',
  title: 'Reject unreviewed ledger rows without a failure reason',
  async run(ctx) {
    const { policy } = loadReviewStagePolicy();
    if (!policy) return simWorldFailure('Review stage policy unavailable');
    const io: ReviewIo = { store: fileReviewLedgerStore(ctx.universeRoot), policy, pidAlive: () => true };
    const now = new Date('2026-12-18T00:00:00Z');
    const base = { head: 'a'.repeat(40), actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra' } as const;
    const red = { ...base, reviewed: false, verdict: null, failed: true };
    const rejected = recordReviewResult(io, { ...red, pr: 101 }, now);
    const read = io.store.read();
    ctx.recorder.event('review.rejection', rejected);
    if (rejected.ok || rejected.reason !== 'reviewed:false row requires a non-empty failureReason'
      || !read.ok || read.rows.length !== 0) {
      return simWorldFailure('A missing reason must be refused without writing a ledger row');
    }

    // Synthetic reviewer logs enter the real parser, file ledger and train readback.
    for (const [pr, log, expected] of [
      [102, '{"failureReason":"delta-diff-over-budget: run --full"}', 'delta-diff-over-budget: run --full'],
      [103, '{"failureReason":"waiver-needed: review cap reached"}', 'waiver-needed'],
      [104, '{"failureReason":"auth-expired: token expired"}', 'auth-expired'],
      [105, '{"failureReason":"placement-failed: not-signed-in"}', 'placement-failed'],
    ] as const) {
      const result = recordReviewResult(io, { ...red, pr, failureReason: failureReasonFromLog(log) }, now);
      if (!result.ok) return simWorldFailure(result.reason);
      const train = dispatchTrainReview(io, pr, base.head, now);
      ctx.recorder.event('review.readback', { pr, ...train });
      if (result.entry.reviewed !== false || !result.entry.failureReason?.includes(expected)
        || train.state !== 'no-verdict' || !train.line.includes(expected)) {
        return simWorldFailure(`Missing ${expected} in review result or train output: ${train.line}`);
      }
    }

    const pass = recordReviewResult(io, { ...base, pr: 106, reviewed: true, verdict: 'pass' }, now);
    if (!pass.ok || !pass.entry.reviewed || pass.entry.verdict !== 'pass' || pass.entry.failureReason !== null) {
      return simWorldFailure('A completed review must still pass without a failure reason');
    }
    return { ok: true };
  },
}];
