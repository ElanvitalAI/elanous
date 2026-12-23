// IMMUNE-내부 문서 — An unacknowledged primary handoff body moves the repair to fallback level 1
// Drives the real failure inbox (submit → sweep → handoff → re-handoff → close) against a fake message store in
// ctx.universeRoot. Done-when «폴백 1»: the primary body never acknowledges, the next attempt goes to the first fallback
// body (COS), and the handoff closes on that body. Edge: an acknowledging primary keeps the repair (no needless fallback).
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { closeFailure, failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MINUTE = 60_000;
const STRUCTURAL_MIN = 30; // graphs/policies/failure-inbox.yaml failure_structural_min (independent literal)

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'IMMUNE-HANDOFF-BODY-FALLBACK',
    title: "An unacknowledged primary handoff body moves the repair to fallback level 1",
    async run(ctx) {
      const root = join(ctx.universeRoot, `immune-handoff-body-fallback-${ctx.engine}-${ctx.seed}`);
      const now = Date.UTC(2026, 11, 22, 3, 0, 0) + ctx.seed * 1000;
      try {
        // Same failure signature twice → one row (merge, no duplicate).
        const silent = await submitFailure(`Synthetic supply refill stall seed ${ctx.seed}`, { kind: 'loop', ref: 'supply-refill' }, root, now);
        const again = await submitFailure(`Synthetic supply refill stall seed ${ctx.seed}`, { kind: 'loop', ref: 'supply-refill' }, root, now + 1);
        assert.equal(again.id, silent.id);
        const answering = await submitFailure(`Synthetic assignment stall seed ${ctx.seed}`, { kind: 'other', ref: 'hand-assignment' }, root, now + 2);
        await sweepFailures(root, now + 3);
        const store = openMsgStore(join(root, 'msg/messages.db'));
        try {
          const first = store.findByProvenanceKey(`failure:${silent.id}:handoff:1`)!;
          assert.equal(first.to, 'BRD');
          const assigned = store.findByProvenanceKey(`failure:${answering.id}:handoff:1`)!;
          assert.equal(assigned.to, 'DSP');
          // The assignment body acknowledges; the supply body stays silent (unavailable).
          store.ackMessage('DSP', assigned.id, 'acked');
          await sweepFailures(root, now + STRUCTURAL_MIN * MINUTE + 10);

          const fallback = store.findByProvenanceKey(`failure:${silent.id}:handoff:2`)!;
          assert.equal(fallback.to, 'COS');
          assert.equal(fallback.from, 'HEAL');
          assert.deepEqual(fallback.refs, [`failure:${silent.id}`]);
          const row = failures(root).find(r => r.id === silent.id)!;
          assert.equal(row.count, 2);
          assert.equal(row.handoffAttempt, 2);
          assert.equal(row.handoffTo, 'COS');
          assert.equal(row.owner, 'COS');
          assert.equal(row.decision, 'HEAL handoff cell-supply -> COS');
          assert.equal(failures(root).filter(r => r.ref === 'supply-refill').length, 1);

          const kept = store.findByProvenanceKey(`failure:${answering.id}:handoff:2`)!;
          assert.equal(kept.to, 'DSP');
          assert.equal(failures(root).find(r => r.id === answering.id)!.handoffTo, 'DISPATCH');

          // The fallback body lands the repair: the same failure id closes and its handoff mail is done.
          await closeFailure(silent.id, 'test green synthetic-fallback-repair', root, now + STRUCTURAL_MIN * MINUTE + 20);
          const closed = failures(root).find(r => r.id === silent.id)!;
          assert.equal(closed.status, 'closed');
          assert.equal(closed.proof, 'test green synthetic-fallback-repair');
          assert.equal(store.explicitAck('COS', fallback.id), 'done');
          assert.equal(store.list('BRD').length, 0);
          ctx.recorder.event('handoff.fallback-1', { failure: silent.id, primary: first.to, fallback: fallback.to, closed: closed.status });
          await closeFailure(answering.id, 'test green synthetic-assignment-repair', root, now + STRUCTURAL_MIN * MINUTE + 30);
        } finally { store.close(); }
        return { ok: true };
      } catch (error) {
        const message = error instanceof Error ? error.message.split('\n').slice(0, 4).join(' ') : String(error);
        return simWorldFailure(`handoff body fallback: ${message}`, message);
      }
    },
  },
];
