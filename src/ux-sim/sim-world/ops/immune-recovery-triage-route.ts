// IMMUNE-RECOVERY-TRIAGE-ROUTE — RECOVERY triage routes slot to BRD, hand to DSP, and body/brain to GUARDIAN
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { closeFailure, failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'IMMUNE-RECOVERY-TRIAGE-ROUTE',
    title: 'RECOVERY triage routes slot to BRD, hand to DSP, and body/brain to GUARDIAN',
    async run(ctx) {
      const root = ctx.universeRoot;
      const now = 1_766_000_000_000 + ctx.seed * 10_000;
      const retryDelayMs = 30 * 60_000;

      const routes = [
        { handoff: 'cell-supply', kind: 'loop', ref: 'supply-refill', expectedTo: 'BRD', expectedHandoffTo: 'SUPPLY', expectedOwner: 'SUPPLY' },
        { handoff: 'hand-assignment', kind: 'other', ref: 'hand-assignment', expectedTo: 'DSP', expectedHandoffTo: 'DISPATCH', expectedOwner: 'DISPATCH' },
        { handoff: 'resource-lease', kind: 'vm', ref: 'resource-lease', expectedTo: 'GUARDIAN', expectedHandoffTo: 'GUARDIAN', expectedOwner: 'HEAL' },
      ] as const;

      const ordered = ctx.seed % 2 === 1 ? routes : [...routes].reverse();
      for (const route of ordered) {
        const line = `Synthetic ${route.handoff} failure`;
        const first = await submitFailure(line, { kind: route.kind, ref: route.ref, signature: `sig:${route.ref}` }, root, now);
        const repeat = await submitFailure(line, { kind: route.kind, ref: route.ref, signature: `sig:${route.ref}`, handoff: route.handoff }, root, now + 1);
        assert.equal(first.id, repeat.id, `duplicate signature for ${route.ref} must merge into one failure id`);
      }

      await sweepFailures(root, now + 2);
      ctx.recorder.event('triage.routed', { seed: ctx.seed, count: routes.length });

      const store = openMsgStore(join(root, 'msg', 'messages.db'));
      try {
        for (const route of routes) {
          const row = failures(root).find(f => f.ref === route.ref);
          assert.ok(row, `failure row for ${route.ref} must exist`);
          assert.equal(row.kind, route.kind);
          assert.equal(row.owner, route.expectedOwner);
          assert.equal(row.handoffTo, route.expectedHandoffTo);
          assert.equal(row.count, 2);
          assert.equal(row.cell, undefined);

          const mail = store.findByProvenanceKey(`failure:${row.id}:handoff:1`);
          assert.ok(mail, `handoff mail 1 for ${route.ref} must exist`);
          assert.equal(mail.to, route.expectedTo);
          assert.equal(store.list(route.expectedTo).length, 1);
          assert.deepEqual(mail.refs, [`failure:${row.id}`]);
        }

        // Unanswered handoff retries after structural timeout without creating duplicate rows.
        await sweepFailures(root, now + retryDelayMs + 2);
        for (const route of routes) {
          const row = failures(root).find(f => f.ref === route.ref)!;
          assert.equal(row.handoffAttempt, 2);
          assert.ok(store.findByProvenanceKey(`failure:${row.id}:handoff:2`));
        }
        ctx.recorder.event('triage.retried', { attempt: 2 });

        // Close all three routed incidents with evidence and verify handoff cards are cleared.
        for (const route of routes) {
          const row = failures(root).find(f => f.ref === route.ref)!;
          await closeFailure(row.id, 'test green synthetic-triage-route', root, now + retryDelayMs + 10);
          assert.equal(store.list(route.expectedTo).length, 0);
        }
        await sweepFailures(root, now + retryDelayMs * 2);
        assert.ok(failures(root).every(r => r.status === 'closed' && r.handoffAttempt === 2));

        // End-to-end single synthetic incident: intake -> handoff -> linked repair landing -> auto-close.
        const linked = await submitFailure(
          'Synthetic linked slot supply failure',
          { kind: 'loop', ref: 'supply-refill', handoff: 'cell-supply', goalId: 'FU-SYNTHETIC-TRIAGE-17' },
          root,
          now + retryDelayMs * 3,
        );
        const conductorDir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
        writeJsonAtomic(join(conductorDir, 'ledger.json'), {
          goals: { 'FU-SYNTHETIC-TRIAGE-17': { pr: 17, status: 'done' } },
        });
        writeJsonAtomic(join(root, 'land-graph/cell-link-state.json'), { done: { '17': true } });
        writeJsonAtomic(join(root, 'loop-agents/judge-butler/pr-facts.json'), {});
        await sweepFailures(root, now + retryDelayMs * 3 + 1);

        const closedLinked = failures(root).find(r => r.id === linked.id);
        assert.equal(closedLinked?.status, 'closed');
        assert.equal(closedLinked?.proof, 'PR merged #17');
        assert.equal(store.list('BRD').length, 0);
        assert.deepEqual(Object.keys(readLedger({ dir: conductorDir }).goals), ['FU-SYNTHETIC-TRIAGE-17']);
        ctx.recorder.event('triage.closed', { linkedId: linked.id, proof: closedLinked?.proof });
      } finally {
        store.close();
      }

      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 0 });
      return { ok: true };
    },
  },
];
