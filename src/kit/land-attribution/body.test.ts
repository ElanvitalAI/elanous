import { expect, test } from 'bun:test';
import { aggregateLandAttribution, buildAttributedLandFact, withLandingTrailers } from './index.js';
import { parseLandingBody } from './body.js';

test('execution body survives landing trailers and splits deduplicated KPIs independently of author', () => {
  const message = withLandingTrailers('Summary', { body: 'Body: subagent\nRuntime: harness' }, 'train');
  expect(message).toContain('Body: subagent');
  const fact = { ...buildAttributedLandFact({ pr: 11, source: 'train', subject: '', commitBody: message }), ts: '2026-12-21T00:00:00Z' };
  const mission = { ...fact, ref: '12', body: 'mission' };
  const summary = aggregateLandAttribution([fact, fact, mission]);
  expect(summary.byBody).toEqual({ subagent: 1, mission: 1 });
  expect(summary.total).toBe(2);
  expect(parseLandingBody('Runtime: subagent')).toBeNull();
});

test('conflicting body tags never turn into subagent success through trailer or duplicate folding', () => {
  const message = withLandingTrailers('Body: mission', { body: 'Body: subagent' }, 'train');
  expect(parseLandingBody(message, 'Body: subagent')).toBeNull();
  expect(parseLandingBody('Body: subagent\nBody: mission')).toBeNull();
  const fact = { ...buildAttributedLandFact({ pr: 13, source: 'train', subject: '', commitBody: 'Body: subagent' }), ts: '2026-12-21T00:00:00Z' };
  expect(aggregateLandAttribution([fact, { ...fact, body: 'mission' }, fact]).byBody).toEqual({ unidentified: 1 });
});
