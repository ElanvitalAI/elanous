import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readCases } from '../../../kit/case-ledger/index.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR, type GuardianPorts, type GuardianView } from '../../../guardian-agent/body.js';
import { runResidentPulse, type PulseDeps } from '../../../guardian-agent/pulse.js';
import { convergeEvents, gradeTreatmentRows, loadMemoryPolicy, readMemory, readQueueTreatmentEvents, recall, recordMemory, rememberTreatment } from '../../../kit/immune/memory-ledger.js';
import { runQueueImmunePatrol } from '../../../kit/immune/queue-patrol.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'M5-SAME-FAILURE-LESSON-APPLY',
  title: 'The first failed treatment teaches memory to avoid the second failure',
  async run(ctx) {
    const root = ctx.universeRoot;
    const policy = loadMemoryPolicy();
    const signature = { zone: 'queue' as const, antigen: 'car-left-queue', cause: 'unloaded', target: '101' };
    const treatment = { action: 'requeue', target: '101', undo: 'drop-row' };
    const replay = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const fixture = (stateRoot: string) => {
      mkdirSync(stateRoot, { recursive: true });
      const queueFile = join(stateRoot, 'queue');
      const trainLedger = join(stateRoot, 'train.jsonl');
      // Nine independent successful receipts keep the ratio above 0.8 after
      // one failure. A ratio-only implementation would repeat the failed act.
      for (let i = 0; i < 9; i++) recordMemory(rememberTreatment({ signature, treatment,
        reason: 'Synthetic verified recovery', simReplaySha: replay }, {
        at: '2026-12-22T00:00:00.000Z', eventId: `prior-${i}`, result: 'success',
      }), stateRoot);
      const inject = (at: string) => {
        writeFileSync(queueFile, '');
        writeFileSync(trainLedger, JSON.stringify({ at, event: 'train.serve-done',
          cars: [101], requeued: [101], landed: [], culprits: [], refused: [] }) + '\n');
        // Fake disk device: the real atomic writer cannot write over a directory.
        // Recreate the identical fault for each injection, without mocking code.
        rmSync(`${queueFile}.intake`, { recursive: true, force: true });
        mkdirSync(`${queueFile}.intake`);
      };
      const patrol = (at: string) => runQueueImmunePatrol({ stateRoot, now: new Date(at),
        by: 'fixture', queueFile, trainLedger, verifyReplay: sha => sha === replay });
      return { inject, patrol, queueFile };
    };
    try {
      const device = fixture(root);
      device.inject('2026-12-22T00:01:00.000Z');
      const first = device.patrol('2026-12-22T00:01:01.000Z');
      assert.deepEqual(first, { recovered: [], refused: [{ pr: 101, reason: 'requeue-unverified' }], skipped: null });
      const firstFailures = readQueueTreatmentEvents(root).filter(row => row.outcome === 'failure');
      assert.equal(firstFailures.length, 1);
      assert.equal(firstFailures[0]!.treatment.action, 'requeue');
      const receipt = readCases(root, 'immune-queue').find(row => row.meta.outcome === 'failure');
      assert.equal((receipt?.meta.requeueReceipt as { verified?: boolean })?.verified, false);

      // The guardian pulse's real case -> graded memory pipeline. Read the
      // persisted postmortem, never synthesize negative feedback in the scene.
      const before = readMemory(root);
      for (const row of gradeTreatmentRows(convergeEvents(readQueueTreatmentEvents(root), before),
        before, policy, Date.parse('2026-12-22T00:02:00.000Z'))) recordMemory(row, root);
      const learned = readMemory(root).filter(row => row.body.result === 'failure');
      assert.equal(learned.length, 1);
      assert.equal(learned[0]!.body.grade, 'owner-confirm');
      const memory = recall(signature, readMemory(root), policy, Date.parse('2026-12-22T00:02:00.000Z'));
      assert.equal(memory.kind, 'hit');
      if (memory.kind !== 'hit') throw new Error('Expected persisted lesson');
      assert.equal(memory.row.body.successRate, 0.9);

      device.inject('2026-12-22T00:02:00.000Z');
      const second = device.patrol('2026-12-22T00:02:01.000Z');
      assert.deepEqual(second, { recovered: [], refused: [{ pr: 101, reason: 'memory-not-auto' }], skipped: null });
      const failures = readQueueTreatmentEvents(root).filter(row => row.outcome === 'failure');
      assert.equal(failures.length, 1);
      assert.equal(failures.length - firstFailures.length, 0);
      assert.equal(readFileSync(device.queueFile, 'utf8'), '');

      // Without the lesson, the same second fault still fails: neither the
      // source timestamp nor a lock/cooldown can explain the successful avoidance.
      const control = fixture(join(root, 'without-lesson'));
      control.inject('2026-12-22T00:02:00.000Z');
      assert.deepEqual(control.patrol('2026-12-22T00:02:01.000Z'), {
        recovered: [], refused: [{ pr: 101, reason: 'requeue-unverified' }], skipped: null,
      });
      // Exercise the shipped guardian entry, not a scene-authored convergence pipeline.
      const liveRoot = join(root, 'guardian-application');
      const live = fixture(liveRoot);
      live.inject('2026-12-22T00:01:00.000Z');
      assert.deepEqual(live.patrol('2026-12-22T00:01:01.000Z'), first);
      const now = new Date('2026-12-22T00:02:00.000Z');
      const guardianMemory = fileMemory(liveRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
      const view: GuardianView = { now, probes: [], procs: new Map(), registry: new Map(), ready: { total: 0, p0: 0 }, hands: [] };
      const ports: GuardianPorts = { memory: guardianMemory, kill: () => ({ killed: [], skipped: [] }), writeRoute: () => {}, post: () => 1, audit: () => {} };
      const deps: PulseDeps = { stateRoot: liveRoot, now, memory: guardianMemory, probes: () => [], fuelSnapshot: () => null,
        credentials: () => [], scanSecrets: () => [], refreshFuel: () => {}, supervisors: () => [], post: () => 1,
        heavy: () => ({ view, ports, close: () => {} }), beat: () => {}, onlySub: 'patrol',
        treatmentEvents: () => readQueueTreatmentEvents(liveRoot) };
      runResidentPulse(deps);
      const liveLearned = readMemory(liveRoot).filter(row => row.body.result === 'failure');
      live.inject('2026-12-22T00:02:00.000Z');
      assert.deepEqual(live.patrol('2026-12-22T00:02:01.000Z'), second, 'guardian lesson must prevent the repeated failed treatment');
      assert.equal(liveLearned.length, 1, 'guardian must persist the first failure lesson');
      assert.equal(readQueueTreatmentEvents(liveRoot).filter(row => row.outcome === 'failure').length, 1);

      // A retry of one graded receipt must remain idempotent even after a
      // different receipt with the same grade. Both grades come from production.
      const dedupRoot = join(root, 'receipt-retry');
      const retryHistory = readMemory(liveRoot);
      const other = rememberTreatment({ signature, treatment, reason: 'Independent recovery', simReplaySha: replay },
        { at: '2026-12-22T00:00:30.000Z', eventId: 'independent-retry', result: 'success' });
      const [gradedOther] = gradeTreatmentRows([other], retryHistory, policy, now.getTime());
      assert.equal(gradedOther!.body.grade, learned[0]!.body.grade);
      recordMemory(learned[0]!, dedupRoot);
      recordMemory(gradedOther!, dedupRoot);
      recordMemory(learned[0]!, dedupRoot);
      assert.equal(readMemory(dedupRoot).length, 2, 'expected two independent receipts after retry, observed ledger count');
      ctx.recorder.event('immune.same-failure-lesson', {
        injections: 2, first, second, recordedFailures: failures.length,
        repeatFailures: failures.length - firstFailures.length, lessonGrade: learned[0]!.body.grade,
        control: 'requeue-unverified', seed: ctx.seed,
      });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error), 'same-failure-lesson-not-applied');
    }
  },
}];
