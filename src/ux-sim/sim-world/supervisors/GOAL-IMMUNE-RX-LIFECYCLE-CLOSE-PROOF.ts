import { AssertionError, strict as assert } from 'node:assert';
import { appendRx, closeRx, readRx, rows, sweepRxFile, triage } from '../../../kit/elan-ledger/rx.js';
import { loadElanLedgerPolicy, rxPath } from '../../../kit/elan-ledger/policy.js';
import type { SimWorldScenario } from '../types.js';

// Ledger-only lifecycle: setsid, double-fork, sync-busy, reaper, Windows and inherited-fd are N/A.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IMMUNE-RX-LIFECYCLE-CLOSE-PROOF',
  title: 'One prescription closes once after machine verification, including outcome replays',
  async run({ universeRoot, recorder }) {
    try {
      const policy = loadElanLedgerPolicy();
      const vars = { elan: 'immune-proof' };
      const path = rxPath(universeRoot, 'default', vars, policy);
      const now = new Date('2026-12-21T12:00:00Z');
      const later = new Date(now.getTime() + 1);
      const rx = triage(universeRoot, 'default', vars, {
        id: 'synthetic-prescription', elan: 'TC', actor: 'GUARDIAN', kpi: 'repair_pending',
        symptom: 'Synthetic repair awaits verification', door: 'repair',
        due: new Date(now.getTime() + policy.rx.handoffDueMin * 60_000).toISOString(),
        verify: 'repair_pending == 0',
      }, now, policy, { liveness: { live: () => true, deputy: () => null, up: () => null } });
      const outcome = { rx: rx.id, by: rx.actor, outcome: 'done' as const };
      const close = (at = now) => closeRx(universeRoot, 'default', vars, outcome, at, policy);
      assert.equal(close().status, 'done');
      // A receipt is not evidence of repair: unknown and failing measurements leave it unverified.
      assert.deepEqual(sweepRxFile(path, now, () => null, policy), []);
      assert.deepEqual(sweepRxFile(path, now, () => 1, policy), []);
      assert.equal(close(later).status, 'done');
      assert.equal(rows(path).length, 2, 'Duplicate delivery must not append another done row');
      const steps = sweepRxFile(path, later, () => 0, policy);
      assert.equal(steps.length, 1);
      assert.equal(steps[0]?.to, 'verified');
      const verified = readRx(path)[0]!;
      const history = rows(path);
      assert.deepEqual(history.map(r => (r as { status: string }).status), ['open', 'done', 'verified']);
      assert.equal(close(later).status, 'verified', 'A late outcome must not reopen verified work');
      assert.equal(closeRx(universeRoot, 'default', vars, { ...outcome, outcome: 'blocked' }, later, policy).status, 'verified');
      assert.deepEqual(sweepRxFile(path, later, () => 0, policy), []);
      assert.deepEqual(readRx(path), [verified]);
      assert.deepEqual(rows(path), history, 'One prescription must have exactly one verified close');
      recorder.event('immune.rx.lifecycle', { prescribed: 1, closed: steps.length, status: verified.status });

      // An actor replay cannot steal a failed, escalated or card-owned row back from its existing handoff.
      for (const status of ['failed', 'escalated', 'carded'] as const) {
        const row = { ...rx, id: `terminal-${status}`, status };
        appendRx(path, [row]);
        const before = rows(path);
        assert.equal(closeRx(universeRoot, 'default', vars, { ...outcome, rx: row.id }, later, policy).status, status);
        assert.deepEqual(rows(path), before);
      }
      return { ok: true };
    } catch (error) {
      if (!(error instanceof AssertionError)) throw error;
      return { ok: false, reason: 'Prescription lifecycle mismatch', diff: error.message };
    }
  },
}];
