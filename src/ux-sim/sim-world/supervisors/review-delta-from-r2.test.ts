// REVIEW-DELTA-FROM-R2 — the sim scene is the proof (GOAL-REVIEW-DELTA-FROM-R2-PROOF) · plus the replay numbers.
import { expect, test } from 'bun:test';
import rounds45073 from '../../../kit/review-loop/fixtures/review-rounds-45073-1210.json';
import { replayDelta, simWorldScenarios } from './review-delta-from-r2.js';

test('GOAL-REVIEW-DELTA-FROM-R2-PROOF is green', async () => {
  expect(await simWorldScenarios[0]!.run({} as never)).toEqual({ ok: true });
});

test('#45073 replay numbers: rounds 2–7 new findings 30 → 23 · re-raised 12 → 5 · 7 OPEN carries', () => {
  const out = replayDelta((rounds45073 as { rounds: Array<{ head: string; mustFix: string[] }> }).rounds);
  expect(out.perRoundNewBefore).toEqual([8, 9, 7, 0, 5, 9, 0]);
  expect(out.perRoundNewAfter).toEqual([8, 5, 4, 0, 5, 9, 0]);
  expect({ reRaisedBefore: out.reRaisedBefore, reRaisedAfter: out.reRaisedAfter, openCarried: out.openCarried }).toEqual({ reRaisedBefore: 12, reRaisedAfter: 5, openCarried: 7 });
});
