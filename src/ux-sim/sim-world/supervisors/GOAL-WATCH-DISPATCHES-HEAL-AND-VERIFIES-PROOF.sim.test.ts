import { expect, test } from 'bun:test';
import { cases, exercise, expected } from './GOAL-WATCH-DISPATCHES-HEAL-AND-VERIFIES-PROOF.js';
import { lateOrganProof, lateOrganExpected } from './watch-late-organ.js';
test('WATCH late organ writer, next rung and nameless finding', () => {
  expect(lateOrganProof()).toEqual(lateOrganExpected);
});
for (const mode of cases) test('WATCH real entry: ' + mode, () => {
  const observed = exercise(mode);
  expect(observed).toMatchObject(expected[mode]);
  if (mode === 'unknown') {
    // An unrecognised late file must not be woken by name; the shipped catch
    // entry must hand the unresolved incident to its owner instead.
    expect(observed.cut).not.toContain('unknown');
    expect(observed.status).toBe('escalated');
    expect(observed.verified).toBe(0);
  }
});
