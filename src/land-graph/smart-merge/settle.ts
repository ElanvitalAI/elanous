import { join } from 'node:path';
import { readGreenSmartMergeParent } from './body.js';
import { carryReceipt } from '../../kit/receipt-carry/index.js';
import { requestReview, type ReviewIo } from '../../kit/stage-ledger/review.js';
import { readLandReviewLive, liveReviewIo } from '../../kit/stage-ledger/review-live.js';
import type { PrInfo } from '../land-graph.js';

// The identity readers still enforce security, focused evidence and any newer FAIL at admission.
export function settleMerge(stateRoot: string, repo: string, p: PrInfo, newHead: string, green: boolean,
  review = readLandReviewLive(stateRoot, p.number, p.head), io: ReviewIo | null = liveReviewIo(stateRoot)) {
  const input = { stateRoot, repo, pr: p.number, oldHead: p.head, newHead };
  const pregate = green && carryReceipt({ ...input, kind: 'pregate-green' }).verdict === 'carry';
  // A second advance may follow a carry with no new review row. Walk only verified parents.
  const seen = new Set<string>();
  while (!review && !seen.has(input.oldHead)) {
    seen.add(input.oldHead);
    const parent = readGreenSmartMergeParent(join(stateRoot, 'land-graph'), p.number, input.oldHead);
    if (!parent) break;
    input.oldHead = parent;
    review = readLandReviewLive(stateRoot, p.number, parent);
  }
  if (!review) return false;
  if (['pass', 'warn'].includes(review.verdict) && !review.mustFix?.length && !review.securityFindings.length &&
      carryReceipt({ ...input, kind: 'review-clear' }).verdict === 'carry') return pregate;
  if (!io) throw Error('Review ledger unavailable');
  const request = requestReview(io, { pr: p.number, head: newHead, actor: 'LAND-GRAPH', via: 'land-train',
    reason: 'Smart merge delta', since: input.oldHead, trainRepo: repo });
  if (!request.ok) throw Error(request.reason);
  return false;
}
