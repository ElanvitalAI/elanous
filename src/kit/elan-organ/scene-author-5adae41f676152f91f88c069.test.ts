import { expect, test } from 'bun:test';
import { noResultByReviewer, reviewerSwapLever, type ReviewSwapState } from './rx-levers-bodies.js';

test('reviewer failures use the latest eligible pick and exclude future runs', () => {
  const now = Date.parse('2026-12-20T12:00:00Z');
  const counts = noResultByReviewer({ overload: {}, picks: [
    { pr: 1, reviewer: 'new', at: '2026-12-20T11:50:00Z' },
    { pr: 1, reviewer: 'old', at: '2026-12-20T11:40:00Z' },
    { pr: 2, reviewer: 'future', at: '2026-12-20T11:50:00Z' },
  ], headRuns: {
    '1@head': { n: 2, at: '2026-12-20T11:55:00Z' },
    '2@head': { n: 3, at: '2026-12-20T12:05:00Z' },
  } }, now);
  expect([...counts]).toEqual([['new', 2]]);
});

test('reviewer swap uses the last recorded pick on ties and keeps the remaining reviewer available', () => {
  const state: ReviewSwapState = {
    overload: {},
    picks: [
      { pr: 1, reviewer: 'terra', at: '2026-12-20T11:50:00Z' },
      { pr: 1, reviewer: 'grok', at: '2026-12-20T11:50:00Z' },
      { pr: 2, reviewer: 'claude-acp', at: '2026-12-20T11:42:00Z' },
    ],
    headRuns: {
      '1@abc': { n: 3, at: '2026-12-20T11:55:00Z' },
      '2@def': { n: 2, at: '2026-12-20T11:56:00Z' },
    },
  };
  const writes: ReviewSwapState['overload'][] = [];
  const swap = reviewerSwapLever({
    reviewers: ['terra', 'grok', 'claude-acp'],
    policy: () => ({ streakMax: 2, coolMin: 30 }),
    read: () => state,
    write: next => { writes.push(next.overload); return true; },
  });
  expect(swap({} as never, new Date('2026-12-20T12:00:00Z'))).toMatchObject({ ok: true });
  expect(writes).toEqual([{
    grok: { streak: 2, lastAt: '2026-12-20T12:00:00.000Z', swap: true },
    'claude-acp': { streak: 2, lastAt: '2026-12-20T12:00:00.000Z', swap: true },
  }]);
});
