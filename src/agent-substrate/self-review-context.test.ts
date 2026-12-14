import { buildReviewPrompt } from './pr-reviewer.js';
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

test('truncated reviewer context warns against treating unseen files as missing', () => {
  const prompt = buildReviewPrompt({ prDiff: 'small diff', phaseIntent: 'review', reviewerContext: [
    { label: 'PR files', body: 'x'.repeat(95000) + '\nsrc/self-dev/coordinator-observe.ts' },
  ] });
  expect(prompt).toContain('Reviewer context is incomplete');
  expect(prompt).toContain('Do not infer that a file or implementation is missing');
});

test('context status distinguishes truncation from a file read failure', () => {
  const loaded = loadReviewerContext({ contextText: ['x'.repeat(95000)], context: ['src/example.ts'] }, () => ({ kind: 'ok', contents: 'present' }));
  const status = renderReviewerContextStatus(loaded);
  expect(status).toContain('0 not loaded');
  expect(status).toContain('unseen context is unverified');
  expect(loaded.failed).toEqual([]);
});
