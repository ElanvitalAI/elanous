import { expect, test } from 'bun:test';
import { runReviewMixHotSplit } from './review-mix-hot-split.js';

test('review mix emits a measured decrease one full window after the cell goes green', () => {
  const receipts: unknown[] = [];
  const result = runReviewMixHotSplit({
    event(name, data) {
      if (name === 'feature-overlap.hot-split.measured') receipts.push(data);
    },
  });

  expect(result).toEqual({ ok: true });
  expect(receipts).toEqual([expect.objectContaining({
    cell: 'HOT-FILE-SPLIT-LIVE-B9BF87',
    file: 'src/kit/review-mix/live.ts',
    at: '2026-12-14T00:00:00.000Z',
    before: 5.58,
    after: 1.86,
    decreased: true,
  })]);
});
