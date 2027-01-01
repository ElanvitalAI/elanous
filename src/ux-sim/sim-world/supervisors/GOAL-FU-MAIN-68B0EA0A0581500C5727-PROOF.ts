import { runChildHarnessPregateScene } from '../land/child-harness-pregate-from-host.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-68B0EA0A0581500C5727-PROOF',
  title: 'Seed 3 host registration, local receipts, timeout and ledger failure',
  async run(ctx) {
    const result = await runChildHarnessPregateScene({ ...ctx, seed: 3 });
    if (!result.ok) {
      return { ok: false, reason: 'seed 3 host pregate did not complete', diff: result.diff };
    }
    if (!result.observation) {
      return { ok: false, reason: 'seed 3 host pregate did not complete', diff: 'Successful host pregate returned no observation' };
    }
    const { registration, executions, sshFailure, ledgerWriteFailure } = result.observation;
    const checks: Array<[string, boolean]> = [
      ['registration', registration.gcp4Registered && registration.gcp3Registered && registration.aws1Registered && registration.hqExcluded],
      ['admitted hosts', ['gcp4', 'gcp3', 'aws1'].every(host => registration.admitted.includes(host) && registration.resourceFactsPregate.includes(host)) && !registration.admitted.includes('mshq')],
      ['local receipts', executions.length === 3 && executions.every((row, i) => row.host === ['gcp4', 'gcp3', 'aws1'][i] && row.pr === 45031 + i && row.exitCode === 0 && row.outcome.state === 'ready' && !row.prDraftAfter && !row.sshInvoked && row.receiptHost === row.host && row.receiptPr === row.pr && row.receiptHead === row.head && row.receiptSha256Matches)],
      ['host timeout', sshFailure.pr === 45038 && sshFailure.host === 'gcp3' && sshFailure.exitCode === 255 && sshFailure.sshInvoked && sshFailure.workerInvoked && sshFailure.gateStatus === 'RECEIPT_SYNC_RED' && sshFailure.prDraftAfter && !sshFailure.greenReceiptExists && sshFailure.redReceipt?.failure === 'host-timed-out' && sshFailure.redReceipt?.status === 'ERROR' && sshFailure.redReceipt?.host === 'gcp3' && sshFailure.redReceipt?.pr === 45038 && sshFailure.redReceipt?.head === sshFailure.head],
      ['ledger failure', ledgerWriteFailure.pr === 45039 && ledgerWriteFailure.host === 'gcp4' && ledgerWriteFailure.exitCode === 4 && !ledgerWriteFailure.sshInvoked && ledgerWriteFailure.failureReason === 'lane-mkdir-FileExistsError' && ledgerWriteFailure.gateStatus === 'RECEIPT_SYNC_RED' && ledgerWriteFailure.prDraftAfter && !ledgerWriteFailure.greenReceiptExists && ledgerWriteFailure.redReceipt?.status === 'ERROR' && ledgerWriteFailure.redReceipt?.failure === 'receipt-sync-red:lane-mkdir-FileExistsError' && ledgerWriteFailure.redReceipt?.host === 'gcp4' && ledgerWriteFailure.redReceipt?.pr === 45039 && ledgerWriteFailure.redReceipt?.head === ledgerWriteFailure.head],
    ];
    for (const [name, ok] of checks) ctx.recorder.event('proof-check', { name, ok });
    const failed = checks.filter(([, ok]) => !ok).map(([name]) => name);
    return failed.length ? { ok: false, reason: 'seed 3 host pregate assertions failed', diff: failed.join(', ') } : { ok: true };
  },
}];
