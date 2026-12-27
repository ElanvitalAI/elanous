// IMMUNE-LOOP-FAILURE-TO-TRIGGER-OWNER — Loop failure automatically hands off to registered trigger owner
import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { closeFailure, failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { openTriggerRegistry, registerTrigger } from '../../../loops/trigger-registry.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { greenLoopReceipt } from './loop-green-fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'IMMUNE-LOOP-FAILURE-TO-TRIGGER-OWNER',
    title: 'Loop failure automatically hands off to registered trigger owner',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot, `loop-owner-s${ctx.seed}-`));
      const now = Date.now() - 1000;
      try {
        const db = openTriggerRegistry(root);
        try {
          for (const [graphId, owner] of [
            ['fixture-loop-alpha', 'OWNER-ALPHA'],
            ['fixture-loop-beta', 'OWNER-BETA'],
          ] as const) {
            registerTrigger(
              db,
              {
                graphId,
                owner,
                file: 'fixture.yaml',
                cron: '* * * * *',
                goal: { kind: 'file-mtime', path: '{stateRoot}/fixture-proof' },
                goalDeadlineMin: 1,
                maxAttempts: 1,
                backoffSec: [1],
                cutoverAfter: 0,
                staleAfterMin: 1,
              },
              { now: new Date(now) },
            );
          }
        } finally {
          db.close();
        }

        const alpha = await submitFailure(
          'Synthetic loop tick failed',
          { kind: 'loop', ref: 'fixture-loop-alpha', evidence: 'node=tick run=alpha-1' },
          root,
          now,
        );
        const beta = await submitFailure(
          'Synthetic loop tick failed',
          { kind: 'loop', ref: 'fixture-loop-beta', evidence: 'node=tick run=beta-1' },
          root,
          now,
        );

        let classified = 0;
        const helpers = {
          brain: async () => {
            classified++;
            return 'P1 long STRUCTURAL';
          },
        };
        await sweepFailures(root, now + 1, helpers);

        // Repeat same failure signature; should merge into the same row with updated count and evidence.
        await submitFailure(
          'Synthetic loop tick failed',
          { kind: 'loop', ref: 'fixture-loop-alpha', evidence: 'node=tick run=alpha-2' },
          root,
          now + 2,
        );
        await sweepFailures(root, now + 3, helpers);

        const rows = failures(root);
        assert.deepEqual(
          rows.map(r => [r.id, r.owner, r.status, r.count]),
          [
            [alpha.id, 'OWNER-ALPHA', 'routed', 2],
            [beta.id, 'OWNER-BETA', 'routed', 1],
          ],
        );
        assert.equal(rows[0]!.evidence, 'node=tick run=alpha-2');
        assert.equal(classified, 0);
        assert.ok(rows.every(r => !r.cell));

        const store = openMsgStore(join(root, 'msg', 'messages.db'));
        try {
          for (const owner of ['OWNER-ALPHA', 'OWNER-BETA'] as const) {
            const messages = store.list(owner);
            assert.equal(messages.length, 1);
            assert.equal(messages[0]!.intent, 'request');
          }
          assert.equal(store.list('RECOVERY').length, 0);
        } finally {
          store.close();
        }

        const proof = 'test green ' + await greenLoopReceipt(root, 'fixture-loop-alpha', 'repaired');
        await closeFailure(alpha.id, proof, root, Date.now());
        await sweepFailures(root, Date.now(), helpers);

        const closedAlpha = failures(root).find(r => r.id === alpha.id)!;
        assert.equal(closedAlpha.status, 'closed');
        assert.equal(closedAlpha.owner, 'OWNER-ALPHA');
        assert.equal(closedAlpha.proof, proof);

        ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 0 });
        ctx.recorder.event('immune.loop-owner-handoff', {
          owners: rows.map(r => r.owner),
          alphaCount: rows[0]!.count,
          closedStatus: closedAlpha.status,
        });
        return { ok: true };
      } catch (error) {
        return simWorldFailure('loop-owner-handoff', String(error));
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
