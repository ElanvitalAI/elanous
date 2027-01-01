import { runChildHarnessPregateScene } from '../land/child-harness-pregate-from-host.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// FU-MAIN-487588D0B6BC029532CC (#53485 @4e30bd6f1494182d8df094a75abcb2513b3b3404):
// Fake ssh in child-harness-pregate-from-host handles origin preflight commands while
// rejecting worker ssh calls with SIM_SSH_ERROR (seed 2 => host-refused).
export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-MAIN-487588D0B6BC029532CC-PROOF',
    title: 'Prove FU-MAIN-487588D0B6BC029532CC ssh origin preflight repair in child-harness-pregate-from-host',
    async run(ctx) {
      const result = await runChildHarnessPregateScene({
        universeRoot: ctx.universeRoot,
        seed: 2,
        recorder: ctx.recorder,
      });
      if (!result.ok) {
        const detail = result.diff ?? result.reason ?? 'runChildHarnessPregateScene failed';
        const reason = detail.includes('desktop-main-build exit=1')
          ? 'PREGATE_STAGE desktop-main-build exit=1 on main'
          : (result.reason ?? 'seed 2 child-harness-pregate-from-host failed');
        return simWorldFailure(detail, reason);
      }
      const obs = result.observation;
      if (!obs) {
        return simWorldFailure('runChildHarnessPregateScene returned no observation', 'missing observation');
      }
      const regOk =
        obs.registration.gcp4Registered === true &&
        obs.registration.gcp3Registered === true &&
        obs.registration.aws1Registered === true &&
        obs.registration.hqExcluded === true;
      const receiptsOk =
        obs.executions.length === 3 &&
        obs.executions.every(row =>
          row.exitCode === 0 &&
          row.gateStatus === 'LIGHT_PASS_NOT_FULL_GATE' &&
          row.receiptSha256Matches &&
          !row.sshInvoked &&
          !row.prDraftAfter,
        );
      const sshOk =
        obs.sshFailure.redReceipt?.failure === 'host-refused' &&
        obs.sshFailure.gateStatus === 'RECEIPT_SYNC_RED' &&
        obs.sshFailure.exitCode === 255;
      const ledgerOk =
        obs.ledgerWriteFailure.kind === 'ledger-write-failure' &&
        obs.ledgerWriteFailure.gateStatus === 'RECEIPT_SYNC_RED' &&
        obs.ledgerWriteFailure.failureReason === 'lane-mkdir-FileExistsError';
      ctx.recorder.event('simkit.metric', {
        tasks: 4,
        completed: [regOk, receiptsOk, sshOk, ledgerOk].filter(Boolean).length,
      });
      if (!regOk || !receiptsOk || !sshOk || !ledgerOk) {
        return simWorldFailure(
          JSON.stringify({ regOk, receiptsOk, sshOk, ledgerOk }),
          'seed 2 observation mismatch',
        );
      }
      return { ok: true };
    },
  },
];
