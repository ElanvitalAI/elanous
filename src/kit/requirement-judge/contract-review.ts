import { loadJudgeStandards } from '../judge-standards/index.js';
import { fileReviewLedgerStore, projectReviewLedger, readJudgeReview, readLandReview, reviewSubject } from '../stage-ledger/review.js';

export function contractReviewEvidence(stateRoot: string, pr: number, head: string) {
  const read = fileReviewLedgerStore(stateRoot).read();
  if (!read.ok) return { reviewCoreClear: false, securityClear: false, error: read.error ?? 'review ledger unreadable' };
  const projection = projectReviewLedger(read.rows);
  const review = readJudgeReview(projection, pr, head);
  const entry = projection.entries.get(reviewSubject(pr, head));
  const accepted = readLandReview(projection, pr, head);
  const finished = !!entry?.reviewed && !entry.failed && !entry.overload &&
    (entry.state === 'result' || entry.state === 'consumed');
  return {
    reviewCoreClear: !!review && finished && entry.scope !== 'security-4' &&
      !!accepted && review.disposition === 'clear' && !review.must.length,
    securityClear: !!accepted && finished && entry.securityReviewed === true && !entry.securityFindings.length &&
      !!entry.verdict && loadJudgeStandards().security4.clearVerdicts.includes(entry.verdict.toLowerCase()),
  };
}
