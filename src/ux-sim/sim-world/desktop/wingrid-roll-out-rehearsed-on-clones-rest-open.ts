import { join } from 'node:path';
import {
  readOfficeRollout,
  retryOfficeRollout,
  runOfficeRollout,
  type OfficeRolloutPcAdapter,
  type OfficeRolloutStage,
} from '../../../ops/office-rollout.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINGRID-ROLL-OUT-REHEARSED-ON-CLONES-REST-OPEN',
  title: 'Installer loss and administrator request are recorded during clone rollout',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'rollout');
      const calls: string[] = [];
      let disconnected = false;
      const existingDevice: OfficeRolloutPcAdapter = {
        runStage(pc, stage) {
          calls.push(`${pc}:${stage}`);
          if (pc === 'pc-2' && stage === 'doctor' && !disconnected) {
            disconnected = true;
            return { ok: false, reason: 'device powered off' };
          }
          return { ok: true };
        },
      };
      const first = await runOfficeRollout({
        rolloutId: 'existing',
        pcIds: ['pc-1', 'pc-2', 'pc-3'],
        stateRoot: root,
        device: existingDevice,
        runId: 'first',
      });
      const firstLedger = first.ledger;
      if (!firstLedger || firstLedger.pcs['pc-2']?.status !== 'failed' || firstLedger.pcs['pc-2']?.failedStage !== 'doctor') {
        throw Error('existing rollout behavior changed');
      }
      const resumed = await retryOfficeRollout({ rolloutId: 'existing', stateRoot: root, device: existingDevice, runId: 'retry' });
      const saved = readOfficeRollout('existing', root);
      if (!resumed.ok || resumed.targetedPcs.join(',') !== 'pc-2' || saved?.pcs['pc-2']?.status !== 'succeeded') {
        throw Error('existing rollout did not resume the failed clone');
      }
      if (JSON.stringify(calls) !== JSON.stringify([
        'pc-1:install', 'pc-1:doctor', 'pc-1:code',
        'pc-2:install', 'pc-2:doctor',
        'pc-3:install', 'pc-3:doctor', 'pc-3:code',
        'pc-2:doctor', 'pc-2:code',
      ])) throw Error('existing rollout stage sequence changed');
      if (saved.pcs['pc-1']?.receipts.install?.runId !== 'first' || saved.pcs['pc-2']?.receipts.doctor?.runId !== 'retry') {
        throw Error('existing rollout receipts were not preserved');
      }

      let installerRecovered = false;
      const installerLossDevice: OfficeRolloutPcAdapter = {
        runStage(_pc, stage: OfficeRolloutStage) {
          if (stage === 'install' && !installerRecovered) {
            return { ok: false, reason: 'connection lost while installer writes', halfDone: true };
          }
          return { ok: true };
        },
        probeStage: (_pc, stage) => stage === 'install' && installerRecovered ? 'half-done' : 'pending',
      };
      const installerLoss = await runOfficeRollout({
        rolloutId: 'lost-installer',
        pcIds: ['pc-1'],
        stateRoot: root,
        device: installerLossDevice,
        runId: 'first',
      });
      const installerFailure = installerLoss.ledger?.pcs['pc-1'];
      if (installerFailure?.status !== 'failed'
        || installerFailure.failedStage !== 'install'
        || installerFailure.lastReason !== 'connection lost while installer writes'
        || installerFailure.receipts.install !== undefined) {
        throw Error('installer-write clone loss was not recorded');
      }
      installerRecovered = true;
      const installerRetry = await retryOfficeRollout({
        rolloutId: 'lost-installer',
        stateRoot: root,
        device: installerLossDevice,
        runId: 'retry',
      });
      if (!installerRetry.ok || readOfficeRollout('lost-installer', root)?.pcs['pc-1']?.receipts.install?.runId !== 'retry') {
        throw Error('half-written installer did not recover');
      }

      const administratorDevice: OfficeRolloutPcAdapter = {
        runStage(_pc, stage: OfficeRolloutStage) {
          if (stage === 'doctor') return { ok: false, reason: 'administrator approval required' };
          return { ok: true };
        },
      };
      const administratorRequest = await runOfficeRollout({
        rolloutId: 'administrator-request',
        pcIds: ['pc-1'],
        stateRoot: root,
        device: administratorDevice,
        runId: 'first',
      });
      const administratorFailure = administratorRequest.ledger?.pcs['pc-1'];
      if (administratorFailure?.status !== 'failed'
        || administratorFailure.failedStage !== 'doctor'
        || administratorFailure.lastReason !== 'administrator approval required'
        || administratorFailure.receipts.doctor !== undefined) {
        throw Error('administrator request was not recorded');
      }

      const priorCalls = calls.length;
      await retryOfficeRollout({ rolloutId: 'existing', stateRoot: root, device: existingDevice, runId: 'again' });
      if (calls.length !== priorCalls) throw Error('completed rollout was repeated');
      ctx.recorder.event('office.rollout.rest-open', {
        existingRolloutPreserved: true,
        installerLoss: 'connection lost while installer writes',
        administratorRequest: 'administrator approval required',
      });
      return { ok: true };
    } catch (error) {
      return simWorldFailure('office-rollout-rest-open', String(error));
    }
  },
}];
