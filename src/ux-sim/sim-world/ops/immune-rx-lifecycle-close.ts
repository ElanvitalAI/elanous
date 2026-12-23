// IMMUNE-RX-LIFECYCLE-CLOSE — Prescription row closes once only after fulfillment is confirmed
import { AssertionError, strict as assert } from 'node:assert';
import { appendRx, closeRx, readRx, rows, sweepRxFile, triage } from '../../../kit/elan-ledger/rx.js';
import { loadElanLedgerPolicy, rxPath } from '../../../kit/elan-ledger/policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'IMMUNE-RX-LIFECYCLE-CLOSE',
    title: 'Prescription row closes once only after fulfillment is confirmed',
    async run(ctx) {
      try {
        const policy = loadElanLedgerPolicy();
        const vars = { elan: 'immune-rx-lifecycle' };
        const path = rxPath(ctx.universeRoot, 'default', vars, policy);
        const now = new Date('2026-12-22T12:00:00Z');
        const later = new Date(now.getTime() + 1_000);
        const rx = triage(ctx.universeRoot, 'default', vars, {
          id: 'rx-lifecycle-1',
          elan: 'TC',
          actor: 'GUARDIAN',
          kpi: 'repair_pending',
          symptom: 'Synthetic repair awaits fulfillment confirmation',
          door: 'repair',
          due: new Date(now.getTime() + policy.rx.handoffDueMin * 60_000).toISOString(),
          verify: 'repair_pending == 0',
        }, now, policy, { liveness: { live: () => true, deputy: () => null, up: () => null } });

        const outcome = { rx: rx.id, by: rx.actor, outcome: 'done' as const };
        const doneRow = closeRx(ctx.universeRoot, 'default', vars, outcome, now, policy);
        assert.equal(doneRow.status, 'done');

        // Unconfirmed fulfillment (null or failing measurement) must not close the prescription row.
        assert.deepEqual(sweepRxFile(path, now, () => null, policy), []);
        assert.deepEqual(sweepRxFile(path, now, () => 1, policy), []);
        assert.equal(readRx(path).length, 1);
        assert.equal(readRx(path)[0]?.status, 'done');

        // Duplicate done outcome must not append another row.
        assert.equal(closeRx(ctx.universeRoot, 'default', vars, outcome, later, policy).status, 'done');
        assert.equal(rows(path).length, 2);

        // Confirming fulfillment transitions exactly one prescription row to verified (closed).
        const steps = sweepRxFile(path, later, () => 0, policy);
        assert.equal(steps.length, 1);
        assert.equal(steps[0]?.id, 'rx-lifecycle-1');
        assert.equal(steps[0]?.from, 'done');
        assert.equal(steps[0]?.to, 'verified');

        const ledger = readRx(path);
        assert.equal(ledger.length, 1);
        assert.equal(ledger[0]?.status, 'verified');
        assert.deepEqual(rows(path).map(r => (r as { status: string }).status), ['open', 'done', 'verified']);

        // Late or conflicting outcomes and re-sweeps must not reopen or double-close the verified row.
        const historyBeforeReplay = rows(path);
        assert.equal(closeRx(ctx.universeRoot, 'default', vars, outcome, later, policy).status, 'verified');
        assert.equal(closeRx(ctx.universeRoot, 'default', vars, { ...outcome, outcome: 'blocked' }, later, policy).status, 'verified');
        assert.deepEqual(sweepRxFile(path, later, () => 0, policy), []);
        assert.deepEqual(rows(path), historyBeforeReplay);

        // Terminal states (failed, escalated, carded) must not be stolen back by a late done outcome.
        for (const status of ['failed', 'escalated', 'carded'] as const) {
          const terminalRow = { ...rx, id: `terminal-${status}`, status };
          appendRx(path, [terminalRow]);
          const before = rows(path);
          assert.equal(closeRx(ctx.universeRoot, 'default', vars, { ...outcome, rx: terminalRow.id }, later, policy).status, status);
          assert.deepEqual(rows(path), before);
        }

        ctx.recorder.event('immune.rx.lifecycle', { prescribed: 1, closed: steps.length, status: ledger[0]?.status });
        ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 1 });
        return { ok: true };
      } catch (error) {
        if (!(error instanceof AssertionError)) throw error;
        return simWorldFailure('Prescription lifecycle mismatch', error.message);
      }
    },
  },
];
