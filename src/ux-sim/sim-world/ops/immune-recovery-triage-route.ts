// IMMUNE-RECOVERY-TRIAGE-ROUTE — RECOVERY triage routes slot to BRD, hand to DSP, and body/brain to GUARDIAN
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { closeFailure, failures, recordFailure, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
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

      // C1: each class alone reaches its own branch, independently of the mixed scene.
      for (const route of routes) {
        const isolated = join(root, 'c1', route.handoff);
        const id = recordFailure(`C1 ${route.handoff}`, { kind: route.kind, ref: route.ref, handoff: route.handoff }, isolated, now);
        await sweepFailures(isolated, now + 2);
        const box = openMsgStore(join(isolated, 'msg', 'messages.db'));
        try {
          const message = box.findByProvenanceKey(`failure:${id}:handoff:1`);
          const observed = message?.to ?? null;
          assert.equal(observed, route.expectedTo, `C1 ${route.handoff}: expected ${route.expectedTo}, observed ${observed}`);
        } finally { box.close(); }
      }

      // E1: queue all three before one real sweep; no recipient may get another failure.
      const mixedRoot = join(root, 'e1');
      const mixed = routes.map(route => ({ route, id: recordFailure(`E1 ${route.handoff}`, { kind: route.kind, ref: route.ref, handoff: route.handoff }, mixedRoot, now) }));
      await sweepFailures(mixedRoot, now + 2);
      const mixedBox = openMsgStore(join(mixedRoot, 'msg', 'messages.db'));
      try {
        for (const { route, id } of mixed) {
          const actual = mixedBox.list(route.expectedTo).map(m => m.refs);
          const expected = [[`failure:${id}`]];
          assert.deepEqual(actual, expected, `E1 ${route.handoff}: expected ${JSON.stringify(expected)} at ${route.expectedTo}, observed ${JSON.stringify(actual)}`);
        }
      } finally { mixedBox.close(); }

      // U1: submitFailure is the shipped intake; inspect its message before any sweep.
      for (const route of routes) {
        const doorRoot = join(root, 'u1', route.handoff);
        const incident = await submitFailure(`U1 ${route.handoff}`, { kind: route.kind, ref: route.ref, handoff: route.handoff }, doorRoot, now);
        const box = openMsgStore(join(doorRoot, 'msg', 'messages.db'));
        try {
          const mail = box.findByProvenanceKey(`failure:${incident.id}:handoff:1`);
          const actual = { to: mail?.to ?? null, refs: mail?.refs ?? null };
          const expected = { to: route.expectedTo, refs: [`failure:${incident.id}`] };
          assert.deepEqual(actual, expected, `U1 ${route.handoff}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
        } finally { box.close(); }
      }

      const ordered = ctx.seed % 2 === 1 ? routes : [...routes].reverse();
      for (const route of ordered) {
        const line = `Synthetic ${route.handoff} failure`;
        const first = await submitFailure(line, { kind: route.kind, ref: route.ref, signature: `sig:${route.ref}` }, root, now);
        const repeat = await submitFailure(line, { kind: route.kind, ref: route.ref, signature: `sig:${route.ref}`, handoff: route.handoff }, root, now + 1);
        assert.equal(first.id, repeat.id, `Duplicate ${route.ref}: expected id ${first.id}, observed ${repeat.id}`);
      }

      await sweepFailures(root, now + 2);
      ctx.recorder.event('triage.routed', { seed: ctx.seed, count: routes.length });

      const store = openMsgStore(join(root, 'msg', 'messages.db'));
      try {
        for (const route of routes) {
          const row = failures(root).find(f => f.ref === route.ref);
          assert.ok(row, `Failure ${route.ref}: expected a row, observed ${row}`);
          assert.equal(row.kind, route.kind, `Failure ${route.ref} kind: expected ${route.kind}, observed ${row.kind}`);
          assert.equal(row.owner, route.expectedOwner, `Failure ${route.ref} owner: expected ${route.expectedOwner}, observed ${row.owner}`);
          assert.equal(row.handoffTo, route.expectedHandoffTo, `Failure ${route.ref} handoff: expected ${route.expectedHandoffTo}, observed ${row.handoffTo}`);
          assert.equal(row.count, 2, `Failure ${route.ref} count: expected 2, observed ${row.count}`);
          assert.equal(row.cell, undefined, `Failure ${route.ref} cell: expected undefined, observed ${row.cell}`);

          const mail = store.findByProvenanceKey(`failure:${row.id}:handoff:1`);
          assert.ok(mail, `Failure ${row.id} first handoff: expected mail, observed ${mail}`);
          assert.equal(mail.to, route.expectedTo, `Failure ${row.id} recipient: expected ${route.expectedTo}, observed ${mail.to}`);
          const mailCount = store.list(route.expectedTo).length;
          assert.equal(mailCount, 1, `Failure ${row.id} recipient count: expected 1, observed ${mailCount}`);
          assert.deepEqual(mail.refs, [`failure:${row.id}`], `Failure ${row.id} refs: expected ${JSON.stringify([`failure:${row.id}`])}, observed ${JSON.stringify(mail.refs)}`);
        }

        // Unanswered handoff retries after structural timeout without creating duplicate rows.
        await sweepFailures(root, now + retryDelayMs + 2);
        for (const route of routes) {
          const row = failures(root).find(f => f.ref === route.ref)!;
          assert.equal(row.handoffAttempt, 2, `Failure ${row.id} attempt: expected 2, observed ${row.handoffAttempt}`);
          const retry = store.findByProvenanceKey(`failure:${row.id}:handoff:2`);
          assert.ok(retry, `Failure ${row.id} retry: expected mail, observed ${retry}`);
        }
        ctx.recorder.event('triage.retried', { attempt: 2 });

        // Close all three routed incidents with evidence and verify handoff cards are cleared.
        for (const route of routes) {
          const row = failures(root).find(f => f.ref === route.ref)!;
          let evidence = 'PR merged #1';
          if (route.kind === 'loop') {
            const receiptPath = join(root, `receipt-${route.ref}.json`);
            writeJsonAtomic(receiptPath, {
              graphId: route.ref,
              status: 'done',
              dryRun: false,
              runId: `synthetic-${route.ref}-${ctx.seed}`,
              startedAt: new Date(now + retryDelayMs + 3).toISOString(),
              finishedAt: new Date(now + retryDelayMs + 4).toISOString(),
            });
            evidence = `test green ${receiptPath}`;
          }
          await closeFailure(row.id, evidence, root, now + retryDelayMs + 10);
          const remaining = store.list(route.expectedTo).length;
          assert.equal(remaining, 0, `Failure ${row.id} cards: expected 0, observed ${remaining}`);
        }
        await sweepFailures(root, now + retryDelayMs * 2);
        const finalRows = failures(root);
        assert.ok(finalRows.every(r => r.status === 'closed' && r.handoffAttempt === 2), `Closed failures: expected all closed with attempt 2, observed ${JSON.stringify(finalRows.map(r => ({ id: r.id, status: r.status, attempt: r.handoffAttempt })))}`);

        // End-to-end single synthetic incident: intake -> handoff -> linked repair landing -> auto-close.
        const linked = await submitFailure(
          'Synthetic linked slot supply failure',
          { kind: 'loop', ref: 'supply-refill', handoff: 'cell-supply', goalId: 'FU-SYNTHETIC-TRIAGE-17' },
          root,
          now + retryDelayMs * 3,
        );
        const conductorDir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
        writeJsonAtomic(join(conductorDir, 'ledger.json'), {
          goals: { 'FU-SYNTHETIC-TRIAGE-17': { id: 'FU-SYNTHETIC-TRIAGE-17', pr: 17, status: 'done' } },
        });
        writeJsonAtomic(join(root, 'land-graph/cell-link-state.json'), { done: { '17': true } });
        writeJsonAtomic(join(root, 'loop-agents/judge-butler/pr-facts.json'), {});
        await sweepFailures(root, now + retryDelayMs * 3 + 1);

        const closedLinked = failures(root).find(r => r.id === linked.id);
        assert.equal(closedLinked?.status, 'closed', `Linked failure ${linked.id} status: expected closed, observed ${closedLinked?.status}`);
        assert.equal(closedLinked?.proof, 'PR merged #17', `Linked failure ${linked.id} proof: expected PR merged #17, observed ${closedLinked?.proof}`);
        const brdCount = store.list('BRD').length;
        assert.equal(brdCount, 0, `Linked failure ${linked.id} BRD cards: expected 0, observed ${brdCount}`);
        const goalIds = Object.keys(readLedger({ dir: conductorDir }).goals);
        assert.deepEqual(goalIds, ['FU-SYNTHETIC-TRIAGE-17'], `Linked ledger goals: expected ["FU-SYNTHETIC-TRIAGE-17"], observed ${JSON.stringify(goalIds)}`);
        ctx.recorder.event('triage.closed', { linkedId: linked.id, proof: closedLinked?.proof });
      } finally {
        store.close();
      }

      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 0 });
      return { ok: true };
    },
  },
];
