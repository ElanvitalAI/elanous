// #45922: the merge-time admission was re-read, but a delegated waiver admitted the review;
// the receipt lane then revived the unrecorded operator removal. Replay both real paths.
import { simWorldScenarios as proof } from '../supervisors/GOAL-LAND-REVIEW-FAIL-BLOCKS-AT-MERGE-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REVIEW-FAIL-BLOCKS-AT-MERGE',
  title: 'Late blocking reviews and recorded drops stay out of the merge train',
  async run(ctx) {
    let observed: Record<string, unknown> | undefined;
    const recorder = { ...ctx.recorder, event(kind: string, data?: Readonly<Record<string, unknown>>) {
      ctx.recorder.event(kind, data);
      if (kind === 'land.review-fail-at-merge') observed = data?.observed as Record<string, unknown>;
    } };
    const result = await proof[0]!.run({ ...ctx, recorder });
    if (!result.ok) return result;
    const expected: Record<string, unknown> = {
      docsBoardedWithoutReview: true, c1Merged: [45924], c1ReviewFailAtMerge: [45922, 45923],
      c1ParkedDocs: true, c1ParkedCode: true, c1LinesKept: true,
      lateMerged: [], lateReviewFailAtMerge: [45925], lateParked: true,
      edgeOnlyMerged: [45923], edgeOnlyReviewFailAtMerge: [],
      dropRemovedLine: true, sameHeadReAdded: false, undroppedAdmitted: true,
      newHeadQueuedBeforeFactsMove: false, newHeadBoards: true,
      mutationSameHeadReAdded: true, frozenMerged: [45922, 45923, 45924],
    };
    const wrong = Object.keys(expected).filter(k => JSON.stringify(observed?.[k]) !== JSON.stringify(expected[k]));
    return wrong.length ? { ok: false, reason: 'contract mismatch', diff: wrong.map(k => `${k}: ${JSON.stringify(observed?.[k])} != ${JSON.stringify(expected[k])}`).join('; ') } : { ok: true };
  },
}];
