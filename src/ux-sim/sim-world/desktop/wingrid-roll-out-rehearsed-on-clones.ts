import { join } from 'node:path';
import { readOfficeRollout, retryOfficeRollout, runOfficeRollout, type OfficeRolloutPcAdapter, type OfficeRolloutStage } from '../../../ops/office-rollout.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINGRID-ROLL-OUT-REHEARSED-ON-CLONES',
  title: 'Office rollout rehearsed on three clones',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'rollout');
      const calls: string[] = [];
      const redemptions: string[] = [];
      const code = 'synthetic-join-code-5831';
      let disconnected = false;
      const device: OfficeRolloutPcAdapter = {
        runStage(pc, stage) {
          calls.push(`${pc}:${stage}`);
          if (pc === 'pc-2' && stage === 'doctor' && !disconnected) {
            disconnected = true;
            return { ok: false, reason: 'device powered off' };
          }
          if (stage === 'code') redemptions.push(`${pc}:${code}`);
          return { ok: true };
        },
      };
      const first = await runOfficeRollout({ rolloutId: 'three', pcIds: ['pc-1', 'pc-2', 'pc-3'], stateRoot: root, device, runId: 'first' });
      if (!disconnected || first.ledger?.pcs['pc-2']?.status !== 'failed' || first.ledger.pcs['pc-2']?.failedStage !== 'doctor') throw Error('second clone did not fail during doctor');
      const retried = await retryOfficeRollout({ rolloutId: 'three', stateRoot: root, device, runId: 'retry' });
      const saved = readOfficeRollout('three', root);
      if (!retried.ok || retried.successfulStagesRerun !== 0 || JSON.stringify(retried.targetedPcs) !== '["pc-2"]') throw Error('retry did not resume only the failed clone');
      if (JSON.stringify(calls) !== '["pc-1:install","pc-1:doctor","pc-1:code","pc-2:install","pc-2:doctor","pc-3:install","pc-3:doctor","pc-3:code","pc-2:doctor","pc-2:code"]') throw Error('stage execution sequence differs');
      for (const pc of ['pc-1', 'pc-2', 'pc-3']) {
        const row = saved?.pcs[pc];
        if (row?.status !== 'succeeded' || JSON.stringify(Object.keys(row.receipts).sort()) !== '["code","doctor","install"]') throw Error(`missing receipts for ${pc}`);
        for (const stage of ['install', 'doctor', 'code'] as const) {
          if (row.receipts[stage]?.stage !== stage || row.receipts[stage]?.status !== 'completed') throw Error(`bad receipt for ${pc}:${stage}`);
        }
      }
      if (saved?.pcs['pc-2']?.receipts.install?.runId !== 'first' || saved?.pcs['pc-2']?.receipts.doctor?.runId !== 'retry') throw Error('receipt provenance differs');
      if (JSON.stringify(redemptions) !== JSON.stringify(['pc-1:synthetic-join-code-5831', 'pc-3:synthetic-join-code-5831', 'pc-2:synthetic-join-code-5831']) || JSON.stringify({ first, retried, saved }).includes(code)) throw Error('join code usage or report secrecy differs');
      await retryOfficeRollout({ rolloutId: 'three', stateRoot: root, device, runId: 'again' });
      if (calls.length !== 10) throw Error('repeated retry ran stages');
      for (const [stage, reason] of [['install', 'connection lost while installer writes'], ['doctor', 'administrator approval required']] as const) {
        let recovered = false;
        const edgeDevice: OfficeRolloutPcAdapter = {
          runStage(_pc, current: OfficeRolloutStage) { return current === stage && !recovered ? { ok: false, reason, halfDone: stage === 'install' } : { ok: true }; },
          probeStage: (_pc, current) => current === 'install' && recovered ? 'half-done' : 'pending',
        };
        const edge = await runOfficeRollout({ rolloutId: stage, pcIds: ['pc-1'], stateRoot: root, device: edgeDevice, runId: 'first' });
        const row = edge.ledger?.pcs['pc-1'];
        if (row?.status !== 'failed' || row.failedStage !== stage || row.lastReason !== reason || row.receipts[stage] !== undefined) throw Error(`${stage} failure was not preserved`);
        if (stage === 'install') {
          recovered = true;
          const retry = await retryOfficeRollout({ rolloutId: stage, stateRoot: root, device: edgeDevice, runId: 'retry' });
          if (!retry.ok || readOfficeRollout(stage, root)?.pcs['pc-1']?.receipts.install?.runId !== 'retry') throw Error('half-written installer did not recover');
        }
      }
      ctx.recorder.event('office.rollout.rehearsal', { clones: 3, receipts: 9, rerun: retried.successfulStagesRerun });
      return { ok: true };
    } catch (error) {
      return simWorldFailure('office-rollout-rehearsal', String(error));
    }
  },
}];
