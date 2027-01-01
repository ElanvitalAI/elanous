// CLEAR-SUITE-1B79A7A3C358 — Verify how a run of the test suite is read and fleet-conductor capsule retry/PR harvest for CLEAR-SUITE-1B79A7A3C358
import assert from 'node:assert/strict';
import { readSuiteRun } from '../../../land-graph/train/night-piece.js';
import { nodeAutopsy, nodeHarvest, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { splitFixture } from './fleet-decompose-launch-via-conductor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'CLEAR-SUITE-1B79A7A3C358';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id,
    title: 'Verify how a run of the test suite is read and fleet-conductor capsule retry/PR harvest for CLEAR-SUITE-1B79A7A3C358',
    async run(ctx) {
      try {
        const failedRun = readSuiteRun({
          log: 'Ran 4 tests across 1 file. [1.00s]\n',
          junit: '<testsuites><testsuite name="s"><testcase file="src/a.test.ts" name="saves"><failure message="boom"/></testcase></testsuite></testsuites>',
        });
        assert.equal(failedRun.ran, 4);
        assert.deepEqual(failedRun.failing, ['src/a.test.ts > saves']);

        const cleanRun = readSuiteRun({
          log: 'Ran 4 tests across 1 file. [1.00s]\n',
          junit: '<testsuites><testsuite name="s"><testcase file="src/a.test.ts" name="saves"/></testsuite></testsuites>',
        });
        assert.equal(cleanRun.ran, 4);
        assert.deepEqual(cleanRun.failing, []);

        const sub = {
          id,
          title: 'CLEAR-SUITE-1B79A7A3C358 verification and repair',
          doneWhen: 'Reproduce the finding on main and verify the fix in a test universe.',
          files: ['src/land-graph/train/night-piece.ts'],
          dependsOn: [],
          sim: 'eln sim new ops/' + id,
        };
        const parent = { id: 'CLEAR-SUITE', goal: sub.title };
        const plan = { subcells: [sub] };
        const envelope = (state: string, summary: string) => JSON.stringify({
          plan: { slots: { slots: 1 } },
          envelopes: [{ id, state, summary }],
        });

        let pinned = false;
        const { worker, d, trace } = await splitFixture(ctx.universeRoot, async () => {
          const first = readLedger(d).goals[id]!;
          nodeHarvest({ ...d, ports: { ...d.ports, readBatch: () => envelope('failed', 'mission startup failed before receipt') } });
          nodeAutopsy(d);
          nodePlace(d);
          const retry = readLedger(d).goals[id]!;
          // Empty poll and a concurrent placement tick must leave the second capsule pinned.
          nodeHarvest({ ...d, ports: { ...d.ports, readBatch: () => null } });
          nodePlace(d);
          const current = readLedger(d).goals[id]!;
          pinned = retry.status === 'placed' && !!retry.batch && retry.batch !== first.batch
            && current.batch === retry.batch && current.host === retry.host;
          return envelope('done', 'CHILD_RESULT ' + id + ' pr=50454 head=bbbbbbbbbbbb');
        });

        await worker.register(sub, parent, plan);
        const result = await worker.runSubCell(sub, 1, parent, plan);
        const ledger = readLedger(d);
        const row = ledger.goals[id];
        const observed = { pinned, batches: Object.keys(ledger.batches).length, status: row?.status, pr: row?.pr };

        assert.equal(pinned, true, `expected capsule retry to stay pinned: ${JSON.stringify({ observed, trace })}`);
        assert.equal(observed.batches, 2);
        assert.equal(row?.status, 'done');
        assert.equal(row?.pr, 50454);
        assert.equal(result.pr, 50454);

        ctx.recorder.event('clear-suite.verified', observed);
        ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 2, costUsd: 0, timeMs: 1 });
        return { ok: true };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return simWorldFailure('CLEAR-SUITE-1B79A7A3C358 verification failed', msg);
      }
    },
  },
];
