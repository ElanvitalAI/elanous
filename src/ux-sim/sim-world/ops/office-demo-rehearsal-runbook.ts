// OFFICE-DEMO-REHEARSAL-RUNBOOK — Three-run virtual office scene 5 demo rehearsal receipts and failure/busy edges
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { triggerOfficeRehearsal, type OfficeScenePort } from '../../../office/demo-rehearsal.js';
import type { SimWorldScenario } from '../types.js';

const UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

function createFakeOfficePort(
  mode: 'pass' | 'fail-second' | 'carrier-busy' | 'needs-human',
  counters: { prepares: number; runs: number; releases: number },
): OfficeScenePort {
  return {
    async acquire() {
      if (mode === 'carrier-busy') return null;
      return {
        async prepare(attempt) {
          counters.prepares += 1;
          assert.equal(attempt, counters.prepares);
        },
        async run(request) {
          counters.runs += 1;
          const outcome = mode === 'needs-human'
            ? 'needs-human'
            : mode === 'fail-second' && counters.runs === 2
              ? 'fail'
              : 'pass';
          return {
            runId: request.runId,
            head: request.head,
            scene: request.scene,
            targets: 3,
            virtualOffice: true,
            universe: request.universe,
            outcome,
            receiptHandle: randomUUID(),
          };
        },
        async release() {
          counters.releases += 1;
        },
      };
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OFFICE-DEMO-REHEARSAL-RUNBOOK',
    title: 'Three-run virtual office scene 5 demo rehearsal receipts and failure/busy edges',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'office-demo-rehearsals');
      const head = 'a1b2c3d4'.repeat(5);

      // C1 + U1: Three consecutive successful scene-5 runs across 3 virtual office targets, with durable receipts.
      const passCounters = { prepares: 0, runs: 0, releases: 0 };
      const passResult = await triggerOfficeRehearsal({
        root,
        head,
        universe: 'test',
        port: createFakeOfficePort('pass', passCounters),
      });
      assert.equal(passResult.status, 'pass');
      assert.equal(passResult.scene, 5);
      assert.equal(passResult.required, 3);
      assert.equal(passResult.universe, 'test');
      assert.equal(passResult.head, head);
      assert.equal(passCounters.prepares, 3);
      assert.equal(passCounters.runs, 3);
      assert.equal(passCounters.releases, 1);
      assert.equal(passResult.rows.length, 3);

      const seenRunIds = new Set<string>();
      const seenHandles = new Set<string>();
      const passDir = join(root, passResult.seriesId);
      assert.deepEqual(
        JSON.parse(readFileSync(join(passDir, 'started.json'), 'utf8')),
        { seriesId: passResult.seriesId, scene: 5, head, universe: 'test', required: 3 },
      );
      assert.deepEqual(JSON.parse(readFileSync(join(passDir, 'summary.json'), 'utf8')), passResult);
      for (let i = 0; i < 3; i++) {
        const row = passResult.rows[i]!;
        assert.equal(row.attempt, i + 1);
        assert.equal(row.status, 'pass');
        assert.equal(row.reason, 'scene-confirmed');
        assert.match(row.runId ?? '', UUID_RE);
        assert.match(row.receiptHandle ?? '', UUID_RE);
        seenRunIds.add(row.runId!);
        seenHandles.add(row.receiptHandle!);
        assert.deepEqual(JSON.parse(readFileSync(join(passDir, `attempt-${i + 1}.json`), 'utf8')), row);
      }
      assert.equal(seenRunIds.size, 3);
      assert.equal(seenHandles.size, 3);

      // E1: One run fails -> retains full reason table and fails the series.
      const failCounters = { prepares: 0, runs: 0, releases: 0 };
      const failResult = await triggerOfficeRehearsal({
        root,
        head,
        universe: 'test',
        port: createFakeOfficePort('fail-second', failCounters),
      });
      assert.equal(failResult.status, 'fail');
      assert.equal(failCounters.prepares, 3);
      assert.equal(failCounters.runs, 3);
      assert.equal(failCounters.releases, 1);
      assert.deepEqual(
        failResult.rows.map((row) => [row.attempt, row.status, row.reason]),
        [
          [1, 'pass', 'scene-confirmed'],
          [2, 'fail', 'scene-failed'],
          [3, 'pass', 'scene-confirmed'],
        ],
      );
      assert.deepEqual(JSON.parse(readFileSync(join(root, failResult.seriesId, 'summary.json'), 'utf8')), failResult);

      // E2: Carrier busy -> reschedule row, zero scene runs.
      const busyCounters = { prepares: 0, runs: 0, releases: 0 };
      const busyResult = await triggerOfficeRehearsal({
        root,
        head,
        universe: 'test',
        port: createFakeOfficePort('carrier-busy', busyCounters),
      });
      assert.equal(busyResult.status, 'reschedule');
      assert.equal(busyCounters.prepares, 0);
      assert.equal(busyCounters.runs, 0);
      assert.equal(busyCounters.releases, 0);
      assert.deepEqual(busyResult.rows, [{ attempt: 0, status: 'reschedule', reason: 'carrier-busy' }]);
      assert.equal(existsSync(join(root, busyResult.seriesId, 'attempt-1.json')), false);
      assert.deepEqual(JSON.parse(readFileSync(join(root, busyResult.seriesId, 'summary.json'), 'utf8')), busyResult);

      // Stop rule: UAC / secure desktop stops immediately as needs-human without retrying.
      const humanCounters = { prepares: 0, runs: 0, releases: 0 };
      const humanResult = await triggerOfficeRehearsal({
        root,
        head,
        universe: 'test',
        port: createFakeOfficePort('needs-human', humanCounters),
      });
      assert.equal(humanResult.status, 'needs-human');
      assert.equal(humanCounters.prepares, 1);
      assert.equal(humanCounters.runs, 1);
      assert.equal(humanCounters.releases, 1);
      assert.equal(humanResult.rows.length, 1);
      assert.equal(humanResult.rows[0]?.status, 'needs-human');
      assert.equal(humanResult.rows[0]?.reason, 'needs-human');
      assert.equal(existsSync(join(root, humanResult.seriesId, 'attempt-2.json')), false);

      // Missing port -> blocked terminal disposition.
      const blockedResult = await triggerOfficeRehearsal({ root, head, universe: 'test' });
      assert.equal(blockedResult.status, 'blocked');
      assert.deepEqual(blockedResult.rows, [{ attempt: 0, status: 'blocked', reason: 'needs SKYDIVE-WIN-OFFICE-DEMO-SCENE' }]);

      ctx.recorder.event('office.demo.rehearsal', {
        passStatus: passResult.status,
        failStatus: failResult.status,
        busyStatus: busyResult.status,
        humanStatus: humanResult.status,
        blockedStatus: blockedResult.status,
      });
      ctx.recorder.event('simkit.metric', { tasks: 5, completed: 5, hints: 0, calls: 0 });
      return { ok: true };
    },
  },
];
