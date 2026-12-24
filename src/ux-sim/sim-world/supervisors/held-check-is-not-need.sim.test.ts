import { expect, test } from 'bun:test';
import { replayHeldNeed } from './held-check-is-not-need.js';

test('checks that wait for a land hold ask for no server', () => {
  const r = replayHeldNeed();
  expect(r.before).toMatchObject({ asked: 1, queued: 55 });
  expect(r.after).toEqual({ asked: 0, queued: 1, waiting: 54, oldest: 2 });
});

test('the hold ended, a check asked by hand and a landed head are needs', () => {
  const r = replayHeldNeed();
  for (const x of [r.released, r.askedByHand, r.landed]) expect(x).toMatchObject({ asked: 1, waiting: 0 });
});
