import { expect, test } from 'bun:test';
import { runSpotPullQueueProof } from './spot-pull-queue-proof.js';
import { checkSpotPullKinds } from './spot-pull-queue-check.js';

test('supervisors/GOAL-SPOT-PULL-QUEUE-ALL-WORK-PROOF · outbound only, HQ reads nine terminal receipts', async () => {
  const proof = await runSpotPullQueueProof();
  checkSpotPullKinds(proof);
  // Both corruptions preserve the old cardinality checks but must be rejected.
  const swapped = proof.assignments.map(a => ({ ...a }));
  [swapped[0]!.assigned, swapped[1]!.assigned] = [swapped[1]!.assigned, swapped[0]!.assigned];
  expect(() => checkSpotPullKinds({ ...proof, assignments: swapped })).toThrow('assignment for');
  const duplicates = [...proof.receipts];
  duplicates[1] = duplicates[0]!;
  expect(() => checkSpotPullKinds({ ...proof, receipts: duplicates })).toThrow('HQ receipt kinds');
  expect(() => checkSpotPullKinds({ ...proof, assignments: [] })).toThrow('requested kinds');
  expect(() => checkSpotPullKinds({ ...proof, receipts: [] })).toThrow('HQ receipt kinds');
  const unknownReceipts = [...proof.receipts];
  unknownReceipts[0] = 'unknown';
  expect(() => checkSpotPullKinds({ ...proof, receipts: unknownReceipts })).toThrow('HQ receipt kinds');
  expect(proof.darwinRunDir !== '').toBe(true); // the «resolve darwin under HOME» repair is on main
  expect(new Set(proof.receivedKinds).size).toBe(9);
  // Test-only fault injection lets the sim verify these exact assertions reject regressions.
  // The production queue and worker above still run before either observation is altered.
  const fault = process.env.SIM_SPOT_KIND_FAULT;
  const assignments = fault === 'swapped-assignments'
    ? proof.assignments.map(({ requested, assigned }) => ({ requested, assigned: requested === 'mission' ? 'review' : requested === 'review' ? 'mission' : assigned }))
    : proof.assignments;
  const receipts = fault === 'duplicate-receipts'
    ? proof.receipts.map((kind, index) => index === 1 ? proof.receipts[0]! : kind)
    : proof.receipts;
  expect(assignments.length).toBe(9);
  for (const { requested, assigned } of assignments) expect(assigned).toBe(requested);
  expect(receipts.length).toBe(9);
  expect(new Set(receipts).size).toBe(9);
  expect(proof.seatMismatch).toEqual([]);
  expect(proof.invalidReceiptStatus).toBe(409);
  expect(proof.inboundHits).toBe(0);
  expect([...proof.queuedOk].sort()).toEqual(['heal-recipe', 'judge', 'review']);
  expect([...proof.harvestShipped].sort()).toEqual(['fleet-goal', 'land-repair', 'mission', 'rail-canary']);
  expect([...proof.editedMarkers].sort()).toEqual(['fleet-goal', 'land-repair', 'mission', 'rail-canary']);
  expect([...proof.receiptsMatched].sort()).toEqual(['heal-recipe', 'judge', 'review', 'test-shard']);
}, 30000);
