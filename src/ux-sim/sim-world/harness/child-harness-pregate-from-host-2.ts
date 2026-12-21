// Exercise the shipped pregate through the existing synthetic host devices, with independent expectations.
import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { runChildHarnessPregateScene } from '../land/child-harness-pregate-from-host.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-HARNESS-PREGATE-FROM-HOST-2',
  title: 'Host pregate receipts and injected failures across seeds',
  async run(ctx) {
    const result = await runChildHarnessPregateScene(ctx);
    if (!result.ok) return result;
    if (!result.observation) return { ok: false, diff: 'Missing observation' };
    try {
      const obs = result.observation;
      equal(obs.registration.gcp4Registered, true);
      equal(obs.registration.gcp3Registered, true);
      equal(obs.registration.aws1Registered, true);
      equal(obs.registration.hqExcluded, true);
      for (const host of ['gcp4', 'gcp3', 'aws1']) {
        ok(obs.registration.admitted.includes(host));
        ok(obs.registration.resourceFactsPregate.includes(host));
      }
      deepStrictEqual(obs.executions.map(row => row.host), ['gcp4', 'gcp3', 'aws1']);
      const base = 45000 + (Math.abs(Math.floor(ctx.seed)) % 1000) * 10;
      for (const [i, row] of obs.executions.entries()) {
        equal(row.pr, base + i + 1);
        equal(row.exitCode, 0);
        equal(row.outcome.state, 'ready');
        equal(row.prDraftAfter, false);
        equal(row.sshInvoked, false);
        equal(row.receiptHost, row.host);
        equal(row.receiptPr, row.pr);
        equal(row.receiptHead, row.head);
        equal(row.receiptSha256Matches, true);
        ok(row.greenReceiptPath?.includes(`${row.pr}-${row.head.slice(0, 12)}-${row.host}`));
      }
      const aws = obs.executions[2]!;
      equal(aws.gateStatus, 'LIGHT_PASS_NOT_FULL_GATE');
      ok(aws.argv.includes('aws1'));
      for (const failure of [obs.sshFailure, obs.ledgerWriteFailure]) {
        ok(failure.exitCode !== 0 && failure.exitCode !== null);
        equal(failure.outcome.state, 'draft');
        equal(failure.prDraftAfter, true);
        equal(failure.greenReceiptExists, false);
      }
      equal(obs.sshFailure.kind, 'ssh-failure');
      equal(obs.sshFailure.sshInvoked, true);
      equal(obs.ledgerWriteFailure.kind, 'ledger-write-failure');
      equal(obs.ledgerWriteFailure.gateStatus, 'RECEIPT_SYNC_RED');
      ctx.recorder.event('host-receipt-assertions', { seed: ctx.seed, hosts: 3, failures: 2 });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    }
  },
}];
