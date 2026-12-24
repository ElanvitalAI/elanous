import { expect, test } from 'bun:test';
import { runNotSeenProof } from './GOAL-FU-MAIN-6E6CAAA9E048695F9E27-PROOF.js';

test('two passes record two not-seen rows', async () => {
  expect(await runNotSeenProof()).toEqual({ ok: true });
});
