// OFFICE-ROLLOUT-RETRY-FROM-STAGE — bulk-rollout retry targets only failed PCs, resumes from their failed stage
// without rerunning successful stages, enforces policy retry budget (ops-values overlay), and handles reboot/redeem/live-lock edges.
// Drives real src/ops/office-rollout.ts against fake per-PC device directories in ctx.universeRoot; expectations are independent literals.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetOpsValuesMemo, setOpsValue } from '../../../kit/ops-values/live.js';
import {
  formatRetryBudgetExhaustedCard,
  loadOfficeRolloutPolicy,
  readOfficeRollout,
  retryOfficeRollout,
  runOfficeRollout,
  saveOfficeRolloutState,
  type OfficeRolloutRunner,
  type OfficeRolloutPcAdapter,
  type OfficeRolloutStage,
  type StageOutcome,
} from '../../../ops/office-rollout.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function makeFakeDevices(devicesRoot: string, pcIds: readonly string[]) {
  for (const pcId of pcIds) mkdirSync(join(devicesRoot, pcId), { recursive: true });
  const devDir = (pcId: string) => join(devicesRoot, pcId);
  const logFile = (pcId: string) => join(devDir(pcId), 'stage-calls.log');
  const recordCall = (pcId: string, stage: OfficeRolloutStage) => appendFileSync(logFile(pcId), `${pcId}:${stage}\n`);
  const callsFor = (pcId: string): string[] => {
    const file = logFile(pcId);
    return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean) : [];
  };
  const allCalls = (): string[] => pcIds.flatMap(callsFor);
  return { devDir, recordCall, callsFor, allCalls };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OFFICE-ROLLOUT-RETRY-FROM-STAGE',
    title: 'Bulk office rollout retries only failed PCs from their failed stage with policy retry budget',
    async run(ctx) {
      resetOpsValuesMemo();
      const simRoot = join(ctx.universeRoot, `seed-${ctx.seed}`);
      const fail = (why: string) => simWorldFailure(why, why);
      let clockMs = Date.parse('2026-12-22T02:00:00Z');
      const now = () => new Date((clockMs += 1000));

      // A device that gives an unknown result must not create a successful receipt.
      const unknown = await runOfficeRollout({ rolloutId: 'unknown-device', pcIds: ['pc-unknown'],
        stateRoot: join(simRoot, 'unknown-state'), now,
        runner: { runStage: () => ({ ok: 'unknown' } as unknown as StageOutcome) } });
      if (unknown.ledger?.pcs['pc-unknown']?.status !== 'failed'
        || unknown.ledger.pcs['pc-unknown']?.lastReason !== 'Invalid device stage outcome'
        || unknown.ledger.pcs['pc-unknown']?.receipts.install !== undefined) {
        return fail('unknown device outcome must not become a completed stage');
      }

      // Exercise the device adapter through an initial rollout and a real retry,
      // rather than manufacturing the receipt history for this integration check.
      {
        const stateRoot = join(simRoot, 'adapter-state');
        const calls: string[] = [];
        let offline = true;
        const device: OfficeRolloutPcAdapter = {
          runStage(pc, stage) {
            calls.push(`${pc}:${stage}`);
            if (pc === 'pc-beta' && stage === 'doctor' && offline) {
              return { ok: false, reason: 'device offline' };
            }
            return { ok: true };
          },
        };
        const initial = await runOfficeRollout({ rolloutId: 'adapter', pcIds: ['pc-alpha', 'pc-beta'],
          stateRoot, device, runId: 'initial', now });
        if (initial.ledger?.pcs['pc-beta']?.failedStage !== 'doctor'
          || initial.ledger.pcs['pc-alpha']?.status !== 'succeeded') {
          return fail('device adapter initial rollout did not record the expected failure');
        }
        offline = false;
        const result = await retryOfficeRollout({ rolloutId: 'adapter', stateRoot, device, runId: 'retry', now });
        const saved = readOfficeRollout('adapter', stateRoot);
        if (!result.ok || JSON.stringify(result.targetedPcs) !== JSON.stringify(['pc-beta'])
          || result.successfulStagesRerun !== 0 || saved?.pcs['pc-beta']?.status !== 'succeeded'
          || saved.pcs['pc-beta']?.receipts.install?.runId !== 'initial'
          || saved.pcs['pc-beta']?.receipts.doctor?.runId !== 'retry'
          || JSON.stringify(calls) !== JSON.stringify(['pc-alpha:install', 'pc-alpha:doctor', 'pc-alpha:code',
            'pc-beta:install', 'pc-beta:doctor', 'pc-beta:doctor', 'pc-beta:code'])) {
          return fail(`device adapter retry did not preserve stage receipts: ${JSON.stringify({ result, calls })}`);
        }
        ctx.recorder.event('office-rollout.device-adapter-retry', { targetedPcs: result.targetedPcs, calls });
      }

      // ── 1. Done-when + C1 + C2: synthetic partial-failure rollout injected at retry entry ─────────────────────────────────
      {
        const stateRoot = join(simRoot, 'main-state');
        const devices = makeFakeDevices(join(simRoot, 'main-devices'), ['pc-alpha', 'pc-beta', 'pc-gamma']);
        writeFileSync(join(devices.devDir('pc-alpha'), 'install.ok'), '1\n');
        writeFileSync(join(devices.devDir('pc-alpha'), 'doctor.ok'), '1\n');
        writeFileSync(join(devices.devDir('pc-alpha'), 'code.redeemed'), '1\n');
        writeFileSync(join(devices.devDir('pc-beta'), 'install.ok'), '1\n');
        writeFileSync(join(devices.devDir('pc-gamma'), 'install.ok'), '1\n');
        writeFileSync(join(devices.devDir('pc-gamma'), 'doctor.ok'), '1\n');

        const stamp = now().toISOString();
        saveOfficeRolloutState({
          schemaVersion: 1,
          rolloutId: 'office-batch-1',
          lastRunId: 'prior-run',
          pcs: {
            'pc-alpha': {
              pcId: 'pc-alpha',
              status: 'succeeded',
              retriesUsed: 0,
              failedStage: null,
              inProgressStage: null,
              lastReason: null,
              receipts: {
                install: { stage: 'install', status: 'completed', completedAt: stamp, runId: 'prior-run' },
                doctor: { stage: 'doctor', status: 'completed', completedAt: stamp, runId: 'prior-run' },
                code: { stage: 'code', status: 'completed', completedAt: stamp, runId: 'prior-run' },
              },
              updatedAt: stamp,
            },
            'pc-beta': {
              pcId: 'pc-beta',
              status: 'failed',
              retriesUsed: 0,
              failedStage: 'doctor',
              inProgressStage: null,
              lastReason: 'doctor service unreachable',
              receipts: {
                install: { stage: 'install', status: 'completed', completedAt: stamp, runId: 'prior-run' },
              },
              updatedAt: stamp,
            },
            'pc-gamma': {
              pcId: 'pc-gamma',
              status: 'failed',
              retriesUsed: 1,
              failedStage: 'code',
              inProgressStage: null,
              lastReason: 'relay 503 unreachable',
              receipts: {
                install: { stage: 'install', status: 'completed', completedAt: stamp, runId: 'prior-run' },
                doctor: { stage: 'doctor', status: 'completed', completedAt: stamp, runId: 'prior-run' },
              },
              updatedAt: stamp,
            },
          },
          cards: {},
          createdAt: stamp,
          updatedAt: stamp,
        }, stateRoot);

        const runner: OfficeRolloutRunner = {
          runStage(pcId, stage): StageOutcome {
            devices.recordCall(pcId, stage);
            if (pcId === 'pc-gamma' && stage === 'code') return { ok: false, reason: 'relay 503 unreachable' };
            writeFileSync(join(devices.devDir(pcId), `${stage}.ok`), '1\n');
            return { ok: true, detail: `${stage} verified` };
          },
        };

        // A succeeded PC with an incomplete ledger must still be ignored. Separately,
        // a later complete receipt must be honoured after the failed stage resumes.
        const distinctRoot = join(simRoot, 'c1-distinct-state');
        const distinct = readOfficeRollout('office-batch-1', stateRoot)!;
        delete distinct.pcs['pc-alpha']!.receipts.code;
        distinct.pcs['pc-beta']!.receipts.code = { stage: 'code', status: 'completed', completedAt: stamp, runId: 'prior-run' };
        delete distinct.pcs['pc-gamma'];
        saveOfficeRolloutState(distinct, distinctRoot);
        const distinctCalls: string[] = [];
        const distinctRetry = await retryOfficeRollout({ rolloutId: 'office-batch-1', stateRoot: distinctRoot, runId: 'c1-distinct', now,
          runner: { runStage(pcId, stage) { distinctCalls.push(`${pcId}:${stage}`); return { ok: true }; } } });
        if (!distinctRetry.ok || JSON.stringify(distinctRetry.skippedSucceededPcs) !== JSON.stringify(['pc-alpha'])
          || distinctRetry.targetedPcs.includes('pc-alpha') || distinctCalls.some(call => call.startsWith('pc-alpha:'))) {
          return fail(`C1 succeeded PC with missing receipt must not be retried: ${JSON.stringify({ distinctRetry, distinctCalls })}`);
        }
        if (JSON.stringify(distinctRetry.resumedFromStage) !== JSON.stringify([{ pcId: 'pc-beta', stage: 'doctor', halfDone: false, outcome: 'succeeded' }])
          || JSON.stringify(distinctCalls) !== JSON.stringify(['pc-beta:doctor'])
          || readOfficeRollout('office-batch-1', distinctRoot)?.pcs['pc-beta']?.receipts.code?.runId !== 'prior-run') {
          return fail(`C1 completed receipt after resume must be skipped: ${JSON.stringify({ distinctRetry, distinctCalls })}`);
        }

        const retry = await retryOfficeRollout({ rolloutId: 'office-batch-1', runner, stateRoot, runId: 'retry-pass-1', now });
        ctx.recorder.event('office-rollout.retry', {
          targetedPcs: retry.targetedPcs,
          resumedFromStage: retry.resumedFromStage,
          successfulStagesRerun: retry.successfulStagesRerun,
          exhaustedCards: retry.exhaustedCards.length,
          deviceCalls: devices.allCalls(),
        });

        // U1: the injected partial-failure ledger went through the shipped retry
        // entry and produced durable retry receipts, not just a shadow response.
        const persisted = readOfficeRollout('office-batch-1', stateRoot);
        if (!retry.ok || JSON.stringify(retry.targetedPcs) !== JSON.stringify(['pc-beta', 'pc-gamma'])
          || JSON.stringify(retry.resumedFromStage) !== JSON.stringify([
            { pcId: 'pc-beta', stage: 'doctor', halfDone: false, outcome: 'succeeded' },
            { pcId: 'pc-gamma', stage: 'code', halfDone: false, outcome: 'needs-human' },
          ]) || JSON.stringify(devices.allCalls()) !== JSON.stringify(['pc-beta:doctor', 'pc-beta:code', 'pc-gamma:code'])
          || persisted?.lastRunId !== 'retry-pass-1' || persisted.pcs['pc-beta']?.receipts.doctor?.runId !== 'retry-pass-1'
          || persisted.pcs['pc-gamma']?.status !== 'needs-human') {
          return fail(`U1 real retry entry did not persist partial-failure outcome: ${JSON.stringify({ retry, persisted })}`);
        }
        if (!retry.ok) return fail(`Expected retry ok=true, got refused=${retry.refused}`);
        if (JSON.stringify(retry.skippedSucceededPcs) !== JSON.stringify(['pc-alpha'])) {
          return fail(`Expected pc-alpha skipped as succeeded, got ${JSON.stringify(retry.skippedSucceededPcs)}`);
        }
        const wantResumed = [
          { pcId: 'pc-beta', stage: 'doctor', halfDone: false, outcome: 'succeeded' },
          { pcId: 'pc-gamma', stage: 'code', halfDone: false, outcome: 'needs-human' },
        ];
        if (JSON.stringify(retry.resumedFromStage) !== JSON.stringify(wantResumed)) {
          return fail(`Expected resumedFromStage=${JSON.stringify(wantResumed)}, got ${JSON.stringify(retry.resumedFromStage)}`);
        }
        if (retry.successfulStagesRerun !== 0) {
          return fail(`Expected 0 successful stages rerun, got ${retry.successfulStagesRerun}`);
        }
        const wantDeviceCalls = ['pc-beta:doctor', 'pc-beta:code', 'pc-gamma:code'];
        if (JSON.stringify(devices.allCalls()) !== JSON.stringify(wantDeviceCalls)) {
          return fail(`Expected device calls=${JSON.stringify(wantDeviceCalls)}, got ${JSON.stringify(devices.allCalls())}`);
        }
        if (retry.exhaustedCards.length !== 1) {
          return fail(`Expected 1 retry-budget-exhausted card, got ${retry.exhaustedCards.length}`);
        }
        const card = retry.exhaustedCards[0]!;
        if (card.kind !== 'retry-budget-exhausted' || card.status !== 'needs-human' || card.pcId !== 'pc-gamma'
          || card.lastReason !== 'relay 503 unreachable' || card.retriesUsed !== 2 || card.retryBudget !== 2) {
          return fail(`Unexpected exhausted card payload: ${JSON.stringify(card)}`);
        }
        if (!formatRetryBudgetExhaustedCard(card).includes('Last reason: relay 503 unreachable')) {
          return fail('Formatted needs-human card omitted last reason');
        }

        // Repeat retry is idempotent: zero device calls and still exactly one card.
        const retryAgain = await retryOfficeRollout({ rolloutId: 'office-batch-1', runner, stateRoot, runId: 'retry-pass-2', now });
        if (!retryAgain.ok || JSON.stringify(devices.allCalls()) !== JSON.stringify(wantDeviceCalls) || retryAgain.exhaustedCards.length !== 1) {
          return fail(`Repeat retry was not idempotent: calls=${JSON.stringify(devices.allCalls())}, cards=${retryAgain.exhaustedCards.length}`);
        }
      }

      // ── 2. C2 ops-values overlay: policy retry budget overridden by ledger without code change ─────────────────────────
      {
        const opsRoot = join(simRoot, 'ops-budget-state');
        const setRes = await setOpsValue(
          { key: 'office-rollout.yaml#retry_budget_per_pc', value: '1', by: 'OP', why: 'sim budget verification' },
          { stateRoot: opsRoot },
        );
        if (!setRes.ok) return fail(`Expected ops-value set to succeed, got ${JSON.stringify(setRes)}`);
        const policy = loadOfficeRolloutPolicy({ stateRoot: opsRoot });
        if (policy.retryBudgetPerPc !== 1) return fail(`Expected retryBudgetPerPc=1 from ops-values, got ${policy.retryBudgetPerPc}`);
      }

      // ── 3. E1: PC rebooted mid-install → detected half-done, re-run install not doctor ─────────────────────────────────
      {
        const stateRoot = join(simRoot, 'e1-state');
        const devices = makeFakeDevices(join(simRoot, 'e1-devices'), ['pc-delta']);
        writeFileSync(join(devices.devDir('pc-delta'), 'install.part'), 'partial-installer-bytes\n');
        const stamp = now().toISOString();
        saveOfficeRolloutState({
          schemaVersion: 1,
          rolloutId: 'office-reboot-1',
          lastRunId: 'reboot-run',
          pcs: {
            'pc-delta': {
              pcId: 'pc-delta',
              status: 'failed',
              retriesUsed: 0,
              failedStage: null,
              inProgressStage: 'install',
              lastReason: 'PC rebooted mid-install',
              // A later receipt from before the interrupted install is stale.
              receipts: { doctor: { stage: 'doctor', status: 'completed', completedAt: stamp, runId: 'reboot-run' } },
              updatedAt: stamp,
            },
          },
          cards: {},
          createdAt: stamp,
          updatedAt: stamp,
        }, stateRoot);

        const retry = await retryOfficeRollout({
          rolloutId: 'office-reboot-1',
          stateRoot,
          runId: 'e1-retry',
          now,
          runner: {
            probeStage: (pcId, stage) => (stage === 'install' && existsSync(join(devices.devDir(pcId), 'install.part')) ? 'half-done' : 'pending'),
            runStage(pcId, stage): StageOutcome {
              devices.recordCall(pcId, stage);
              if (stage === 'install') {
                rmSync(join(devices.devDir(pcId), 'install.part'), { force: true });
                writeFileSync(join(devices.devDir(pcId), 'install.ok'), '1\n');
              }
              return { ok: true };
            },
          },
        });
        ctx.recorder.event('office-rollout.e1', { resumed: retry.resumedFromStage, calls: devices.allCalls() });
        if (!retry.ok || JSON.stringify(retry.resumedFromStage) !== JSON.stringify([{ pcId: 'pc-delta', stage: 'install', halfDone: true, outcome: 'succeeded' }])) {
          return fail(`E1 expected half-done install resume, got ${JSON.stringify(retry.resumedFromStage)}`);
        }
        if (JSON.stringify(devices.allCalls()) !== JSON.stringify(['pc-delta:install', 'pc-delta:doctor', 'pc-delta:code'])) {
          return fail(`E1 expected install->doctor->code calls, got ${JSON.stringify(devices.allCalls())}`);
        }
        const doctorReceipt = readOfficeRollout('office-reboot-1', stateRoot)?.pcs['pc-delta']?.receipts.doctor;
        if (doctorReceipt?.runId !== 'e1-retry' || doctorReceipt.status !== 'completed') {
          return fail(`E1 stale later doctor receipt was not replaced: ${JSON.stringify(doctorReceipt)}`);
        }
      }

      // ── 4. E2: code already redeemed → apply stage skipped, not failed ─────────────────────────────────────────────────
      {
        const stateRoot = join(simRoot, 'e2-state');
        const devices = makeFakeDevices(join(simRoot, 'e2-devices'), ['pc-epsilon']);
        writeFileSync(join(devices.devDir('pc-epsilon'), 'code.redeemed'), 'seat-token-handle\n');
        const stamp = now().toISOString();
        saveOfficeRolloutState({
          schemaVersion: 1,
          rolloutId: 'office-redeem-1',
          lastRunId: 'init-run',
          pcs: {
            'pc-epsilon': {
              pcId: 'pc-epsilon',
              status: 'failed',
              retriesUsed: 0,
              failedStage: 'code',
              inProgressStage: null,
              lastReason: 'transient timeout before verify',
              receipts: {
                install: { stage: 'install', status: 'completed', completedAt: stamp, runId: 'init-run' },
                doctor: { stage: 'doctor', status: 'completed', completedAt: stamp, runId: 'init-run' },
              },
              updatedAt: stamp,
            },
          },
          cards: {},
          createdAt: stamp,
          updatedAt: stamp,
        }, stateRoot);

        // Probe-based redemption is distinct from a runStage redemption outcome.
        const probeRoot = join(simRoot, 'e2-probe-state');
        saveOfficeRolloutState(readOfficeRollout('office-redeem-1', stateRoot)!, probeRoot);
        const probeCalls: string[] = [];
        const probeRetry = await retryOfficeRollout({ rolloutId: 'office-redeem-1', stateRoot: probeRoot, runId: 'e2-probe', now,
          runner: {
            probeStage: (pcId, stage) => stage === 'code' && existsSync(join(devices.devDir(pcId), 'code.redeemed')) ? 'already-redeemed' : 'pending',
            runStage(pcId, stage) { probeCalls.push(`${pcId}:${stage}`); return { ok: false, reason: 'must not apply redeemed code' }; },
          },
        });
        const probePc = readOfficeRollout('office-redeem-1', probeRoot)?.pcs['pc-epsilon'];
        if (!probeRetry.ok || probePc?.status !== 'succeeded' || probePc.receipts.code?.status !== 'skipped-already-redeemed'
          || probeRetry.exhaustedCards.length !== 0 || probeCalls.length !== 0) {
          return fail(`E2 redeemed probe must skip apply and succeed: ${JSON.stringify({ probeRetry, probeCalls })}`);
        }

        const retry = await retryOfficeRollout({
          rolloutId: 'office-redeem-1',
          stateRoot,
          runId: 'e2-retry',
          now,
          runner: {
            runStage(pcId, stage): StageOutcome {
              devices.recordCall(pcId, stage);
              if (stage === 'code' && existsSync(join(devices.devDir(pcId), 'code.redeemed'))) {
                return { ok: false, alreadyRedeemed: true, reason: 'code already redeemed' };
              }
              return { ok: true };
            },
          },
        });
        const saved = readOfficeRollout('office-redeem-1', stateRoot);
        ctx.recorder.event('office-rollout.e2', { status: saved?.pcs['pc-epsilon']?.status, receipt: saved?.pcs['pc-epsilon']?.receipts.code });
        if (!retry.ok || saved?.pcs['pc-epsilon']?.status !== 'succeeded'
          || saved.pcs['pc-epsilon']?.receipts.code?.status !== 'skipped-already-redeemed'
          || retry.exhaustedCards.length !== 0) {
          return fail(`E2 expected skipped-already-redeemed success, got ${JSON.stringify(saved?.pcs['pc-epsilon'])}`);
        }
      }

      // ── 5. E3: retry while first run still live → refused, one run ─────────────────────────────────────────────────────
      {
        const stateRoot = join(simRoot, 'e3-state');
        const devices = makeFakeDevices(join(simRoot, 'e3-devices'), ['pc-zeta']);
        let releaseLive!: () => void;
        const liveGate = new Promise<void>((resolve) => { releaseLive = resolve; });
        let markLiveStarted!: () => void;
        const liveStarted = new Promise<void>((resolve) => { markLiveStarted = resolve; });

        const firstRun = runOfficeRollout({
          rolloutId: 'office-live-1',
          pcIds: ['pc-zeta'],
          stateRoot,
          runId: 'live-run-1',
          now,
          runner: {
            async runStage(pcId, stage): Promise<StageOutcome> {
              devices.recordCall(pcId, stage);
              if (stage === 'install') {
                markLiveStarted();
                await liveGate;
              }
              return { ok: true };
            },
          },
        });
        await liveStarted;
        const secondAttempt = await retryOfficeRollout({
          rolloutId: 'office-live-1',
          stateRoot,
          runId: 'live-retry-2',
          now,
          runner: {
            runStage(pcId, stage): StageOutcome {
              devices.recordCall(pcId, stage);
              return { ok: true };
            },
          },
        });
        releaseLive();
        const firstOutcome = await firstRun;
        ctx.recorder.event('office-rollout.e3', { refused: secondAttempt.refused, calls: devices.allCalls() });
        if (secondAttempt.ok || secondAttempt.refused !== 'run-already-live' || secondAttempt.stagesExecuted.length !== 0) {
          return fail(`E3 expected run-already-live refusal, got ${JSON.stringify(secondAttempt)}`);
        }
        if (!firstOutcome.ok || JSON.stringify(devices.allCalls()) !== JSON.stringify(['pc-zeta:install', 'pc-zeta:doctor', 'pc-zeta:code'])) {
          return fail(`E3 expected single clean run, got ${JSON.stringify(devices.allCalls())}`);
        }
      }

      ctx.recorder.event('simkit.metric', { tasks: 5, completed: 5, hints: 0, calls: 8, costUsd: 0, timeMs: clockMs - Date.parse('2026-12-22T02:00:00Z') });
      return { ok: true };
    },
  },
];
