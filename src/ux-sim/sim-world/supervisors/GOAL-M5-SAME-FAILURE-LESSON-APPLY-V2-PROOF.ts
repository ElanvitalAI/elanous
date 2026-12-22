import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openCase } from '../../../kit/case-ledger/index.js';
import { convergeEvents, gradeTreatmentRows, loadMemoryPolicy, readMemory, readQueueTreatmentEvents, recordMemory, rememberTreatment } from '../../../kit/immune/memory-ledger.js';
import { runQueueImmunePatrol } from '../../../kit/immune/queue-patrol.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-SAME-FAILURE-LESSON-APPLY-V2-PROOF',
  title: 'C1 E1 U1: a failed treatment is not repeated despite a strong success history',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'same-failure-'));
    try {
      const policy = loadMemoryPolicy();
      const now = new Date('2026-12-21T10:00:00Z');
      const pr = 100 + ctx.seed;
      const signature = { zone: 'queue' as const, antigen: 'car-left-queue', cause: 'unloaded', target: String(pr) };
      const treatment = { action: 'requeue', target: String(pr), undo: 'drop-row' };
      const sha = 'a'.repeat(40);
      // Enough successful evidence to keep the aggregate ratio above policy even
      // after failure: only the latest-outcome rule can prevent the next replay.
      const successes = Math.ceil(1 / (1 - policy.auto_min_success));
      for (let i = 0; i < successes; i++) recordMemory(rememberTreatment({ signature, treatment, reason: 'verified fixture', simReplaySha: sha },
        { at: new Date(now.getTime() - 60_000).toISOString(), eventId: `seed-${i}`, result: 'success' }), root);
      const queueFile = join(root, 'queue');
      const trainLedger = join(root, 'train.jsonl');
      const inject = (at: string) => {
        writeFileSync(queueFile, '');
        writeFileSync(trainLedger, JSON.stringify({ at, event: 'train.serve-done', cars: [pr], requeued: [pr], landed: [], culprits: [], refused: [] }) + '\n');
      };
      const patrol = () => runQueueImmunePatrol({ stateRoot: root, now, by: 'fixture', queueFile, trainLedger, verifyReplay: value => value === sha });
      inject(new Date(now.getTime() - 30_000).toISOString());
      const first = patrol();
      // Synthetic negative treatment feedback enters through the same case-ledger
      // source as live patrol receipts, then the guardian's convergence pipeline.
      openCase(root, { domain: 'immune-queue', id: 'failed-treatment', subject: signature.target,
        owner: 'fixture', slaMin: 5, by: 'fixture', why: 'treatment failed',
        meta: { signature, treatment, outcome: 'failure', at: now.toISOString(), eventId: 'failure-1' } }, now);
      const fold = () => {
        const existing = readMemory(root);
        const pending = convergeEvents(readQueueTreatmentEvents(root), existing);
        for (const row of gradeTreatmentRows(pending, existing, policy, now.getTime())) recordMemory(row, root);
      };
      fold();
      const before = readMemory(root);
      fold();
      // Exercise persistence independently of the convergence prefilter too.
      for (const row of before.filter(row => row.body.grade)) recordMemory(row, root);
      const stable = readMemory(root).length === before.length;
      inject(now.toISOString());
      const second = patrol();
      const facts = { first, second, stable, queue: readFileSync(queueFile, 'utf8') };
      ctx.recorder.event('immune.same-failure-lesson', facts);
      return first.recovered.includes(pr) && second.recovered.length === 0 &&
        second.refused.some(row => row.reason === 'memory-not-auto') && stable && facts.queue === ''
        ? { ok: true } : { ok: false, reason: 'failed treatment repeated or unchanged memory grew', diff: JSON.stringify(facts) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
