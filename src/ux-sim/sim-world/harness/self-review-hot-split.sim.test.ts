import { expect, test } from 'bun:test';
import { runSelfReviewHotSplit } from './self-review-hot-split.js';

test('the self-review test split emits one measured receipt after seven days', () => {
  const receipts: unknown[] = [];
  const outcome = runSelfReviewHotSplit({
    event(name, data) {
      if (name === 'feature-overlap.hot-split.measured') receipts.push(data);
    },
  });
  expect(receipts).toEqual([expect.objectContaining({
    event: 'measured',
    cell: 'HOT-FILE-SPLIT-SELF-REVIEW-CLI-TEST-9354D5',
    file: 'src/agent-substrate/self-review-cli.test.ts',
    at: '2026-12-14T00:00:00.000Z',
    before: 3.98,
    after: 0.88,
    decreased: true,
  })]);
  expect(outcome).toEqual({ ok: true });
});
