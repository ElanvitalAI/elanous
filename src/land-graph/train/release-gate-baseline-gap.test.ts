import { expect, test } from 'bun:test';
import { baselineRatchet } from './ratchet-baseline.js';

const title = 'installed checkout passes the release and port gates';
const failure = (detail: string) => `RATCHET_TEST (fail) ${title}\nRATCHET_TEST error: ${detail}`;

// This is the one test that actually runs both gates in scripts/ratchets/release-build-gate.test.ts.
// A green main must not subtract a failing car.
test('a release gate failure stays red without a main failure', () => {
  expect(baselineRatchet({ rc: 1, out: failure('bundle failed') }, []).rc).toBe(1);
});

// PRODUCT GAP: the baseline only carries test names, so a different failure in
// this same test is currently subtracted. Remove .failing when the train can
// distinguish the failure evidence and keep the new failure red.
test.failing('a new port failure is not the same as an existing bundle failure', () => {
  const mainNames = [title]; // main failed the bundle before reaching the port gate
  const car = { rc: 1, out: failure('new prohibited daemon port literal') };
  expect(baselineRatchet(car, mainNames).rc).toBe(1);
});
