import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { runProof } from './GOAL-LAND-REPAIR-63837-PROOF.js';

test('the real push hook refuses a stale repair with both sets of recovery guidance', () => {
  expect(runProof(tmpdir(), process.env.HOOK_UNDER_TEST)).toBeNull();
});
