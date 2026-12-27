// Reviewer changes selected by the placement door are events, not proof that the next reviewer ran.
// Reuse the review stage ledger lock and strict reader: retries do not duplicate a movement and an
// unreadable ledger cannot silently turn an unrecorded transition into a recorded one.
import { fileReviewLedgerStore } from '../stage-ledger/review.js';
import { requestId } from '../stage-ledger/index.js';
import type { Reviewer } from './index.js';

export function recordPlacementFallback(root: string, input: { prs: readonly number[]; attemptId: string; from: Reviewer; to: Reviewer; reason: string; now: number }): boolean {
  if (!input.prs.length || !input.attemptId || !input.reason || !Number.isFinite(input.now)) return false;
  const store = fileReviewLedgerStore(root);
  return store.withLock(() => {
    const read = store.read();
    if (!read.ok) return false;
    for (const pr of new Set(input.prs)) {
      if (read.rows.some(row => row.phase === 'event' && row.meta?.kind === 'placement-fallback' && row.meta.pr === pr &&
        row.meta.attemptId === input.attemptId && row.meta.from === input.from && row.meta.reviewer === input.to)) continue;
      const now = new Date(input.now);
      const result = store.append({ stage: 'review', phase: 'event', id: requestId('review', now), at: now.toISOString(),
        actor: 'SELF-REVIEW', path: 'self-review', subject: `review-placement:${pr}`,
        reason: `placement fallback ${input.from}→${input.to}: ${input.reason}`,
        meta: { kind: 'placement-fallback', pr, from: input.from, reviewer: input.to, attemptId: input.attemptId, state: 'selected' } });
      if (!result.ok) return false;
    }
    return true;
  }, () => false);
}
