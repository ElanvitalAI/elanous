import { expect, test } from 'bun:test';
import * as context from './self-review-context.js';
import { loadReviewerContext, renderReviewerContextStatus, reviewerContextArgs } from './self-review-cli.js';

test('the CLI exposes the extracted reviewer-context contract and preserves argument order', () => {
  expect(context.reviewerContextArgs).toBe(reviewerContextArgs);
  expect(context.loadReviewerContext).toBe(loadReviewerContext);
  expect(context.renderReviewerContextStatus).toBe(renderReviewerContextStatus);

  const contextOrder = reviewerContextArgs(['--context-text', 'first', '--context=missing.md', '--context-text=last']);
  const loaded = loadReviewerContext({ contextOrder }, () => ({ kind: 'missing' }));
  expect(loaded.items.map(item => item.body)).toEqual(['first', 'last']);
  expect(loaded.failed).toEqual([{ path: 'missing.md', kind: 'missing' }]);
  expect(renderReviewerContextStatus(loaded)).toContain('- missing.md: missing');
});
