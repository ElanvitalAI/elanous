import { greenLoopReceipt } from '../ops/loop-green-fixture.js';
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { closeFailure, failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { openTriggerRegistry, registerTrigger } from '../../../loops/trigger-registry.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export async function proveOwnerHandoff(root: string) {
  const now = Date.parse('2026-12-21T12:00:00Z');
  const db = openTriggerRegistry(root);
  try {
    for (const [graphId, owner] of [['fixture-loop-a', 'FIXTURE-OWNER-A'], ['fixture-loop-b', 'FIXTURE-OWNER-B']]) {
      registerTrigger(db, { graphId: graphId!, owner: owner!, file: 'fixture.yaml', cron: '* * * * *',
        goal: { kind: 'file-mtime', path: '{stateRoot}/fixture-proof' }, goalDeadlineMin: 1,
        maxAttempts: 1, backoffSec: [1], cutoverAfter: 0, staleAfterMin: 1 }, { now: new Date(now) });
    }
  } finally { db.close(); }
  const a = await submitFailure('Synthetic loop tick failed', { kind: 'loop', ref: 'fixture-loop-a', evidence: 'node=tick run=fixture-a' }, root, now);
  const b = await submitFailure('Synthetic loop tick failed', { kind: 'loop', ref: 'fixture-loop-b' }, root, now);
  const supply = await submitFailure('Synthetic supply failure', { kind: 'loop', ref: 'supply-refill' }, root, now);
  const host = await submitFailure('Synthetic host failure', { kind: 'host', ref: 'fixture-resource' }, root, now);
  let classified = 0;
  const helpers = { brain: async () => { classified++; return 'P1 long STRUCTURAL'; } };
  await sweepFailures(root, now + 1, helpers);
  // Same incident repeats; the count and new evidence survive routing, with one owner request.
  await submitFailure('Synthetic loop tick failed', { kind: 'loop', ref: 'fixture-loop-a', evidence: 'node=tick run=fixture-repeat' }, root, now + 2);
  await sweepFailures(root, now + 3, helpers);
  const rows = failures(root);
  assert.deepEqual(rows.map(r => [r.id, r.owner, r.status, r.count]), [
    [a.id, 'FIXTURE-OWNER-A', 'routed', 2], [b.id, 'FIXTURE-OWNER-B', 'routed', 1],
    [supply.id, 'SUPPLY', 'routed', 1], [host.id, 'HEAL', 'routed', 1],
  ]);
  assert.equal(rows[0]!.evidence, 'node=tick run=fixture-repeat');
  assert.equal(classified, 0, 'Registered loop failures must bypass generic repair classification');
  assert.ok(rows.every(r => !r.cell), 'Owner handoff must not create a parallel repair cell');
  const store = openMsgStore(join(root, 'msg', 'messages.db'));
  try {
    for (const owner of ['FIXTURE-OWNER-A', 'FIXTURE-OWNER-B', 'BRD', 'HEAL']) {
      const messages = store.list(owner);
      assert.equal(messages.length, 1, owner + ' receives exactly one request');
      assert.equal(messages[0]!.intent, 'request');
    }
    assert.equal(store.list('RECOVERY').length, 0);
  } finally { store.close(); }
  const proof = 'test green ' + await greenLoopReceipt(root, 'fixture-loop-a', 'repaired');
  await closeFailure(a.id, proof, root, Date.now());
  await sweepFailures(root, Date.now(), helpers);
  const closed = failures(root).find(r => r.id === a.id)!;
  assert.equal(closed.status, 'closed');
  assert.equal(closed.owner, 'FIXTURE-OWNER-A');
  assert.equal(closed.proof, proof);
  return { owners: rows.map(r => r.owner), repeatedCount: rows[0]!.count, closed: closed.status };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IMMUNE-LOOP-FAILURE-TO-TRIGGER-OWNER-PROOF',
  title: 'Synthetic loop failure reaches its registered owner row and one request; supply and HEAL routes remain intact',
  async run(ctx) {
    try {
      const receipt = await proveOwnerHandoff(join(ctx.universeRoot, 'owner-handoff'));
      ctx.recorder.event('loop-owner-handoff', receipt);
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'loop-owner-handoff', diff: String(error) }; }
  },
}];
