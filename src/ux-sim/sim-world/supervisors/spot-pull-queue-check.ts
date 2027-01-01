import { strict as assert } from 'node:assert';
import type { SpotPullQueueProof } from './spot-pull-queue-proof.js';

// Independent of the fixture's enqueue list: every kind must appear exactly once.
const expectedKinds = ['mission', 'review', 'judge', 'rail-canary', 'heal-recipe', 'test-shard', 'fleet-goal', 'land-repair', 'pregate'];

export function checkSpotPullKinds(proof: Pick<SpotPullQueueProof, 'assignments' | 'receipts'>): void {
  assert.deepEqual(proof.assignments.map(({ requested }) => requested).sort(), [...expectedKinds].sort(), 'requested kinds');
  for (const { requested, assigned } of proof.assignments) {
    assert.equal(assigned, requested, `assignment for ${requested}`);
  }
  assert.deepEqual([...proof.receipts].sort(), [...expectedKinds].sort(), 'HQ receipt kinds');
}
