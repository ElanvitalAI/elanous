// PROMISE-KEPT-CORE-FINDINGS-OPS-REST-C1 — preserve the core checks and prove the operational PC adapter path.
import { join } from 'node:path';
import { simWorldScenarios as coreScenes } from './core-findings-ops-rest-c1.js';
import {
  retryOfficeRollout,
  runOfficeRollout,
  type OfficeRolloutPcAdapter,
  type OfficeRolloutStage,
} from '../../../ops/office-rollout.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-CORE-FINDINGS-OPS-REST-C1',
  title: 'Operational PC adapter retries only failed PCs from their failed stage',
  async run(ctx) {
    const preserved = await coreScenes[0]!.run(ctx);
    if (!preserved.ok) return preserved;

    const stateRoot = join(ctx.universeRoot, `promise-kept-seed-${ctx.seed}`);
    const calls: string[] = [];
    let retrying = false;
    const device: OfficeRolloutPcAdapter = {
      runStage(pcId: string, stage: OfficeRolloutStage) {
        calls.push(`${pcId}:${stage}`);
        if (!retrying && pcId === 'pc-failed' && stage === 'doctor') {
          return { ok: false, reason: 'doctor unavailable' };
        }
        return { ok: true };
      },
    };

    const initial = await runOfficeRollout({
      rolloutId: 'promise-kept-office-1',
      pcIds: ['pc-failed', 'pc-success'],
      stateRoot,
      runId: 'initial-run',
      device,
    });
    retrying = true;
    const retry = await retryOfficeRollout({
      rolloutId: 'promise-kept-office-1',
      stateRoot,
      runId: 'retry-run',
      device,
    });
    const expectedCalls = [
      'pc-failed:install', 'pc-failed:doctor',
      'pc-success:install', 'pc-success:doctor', 'pc-success:code',
      'pc-failed:doctor', 'pc-failed:code',
    ];
    const failedPc = retry.ledger?.pcs['pc-failed'];
    const successfulPc = retry.ledger?.pcs['pc-success'];
    if (!initial.ok || initial.ledger?.pcs['pc-failed']?.status !== 'failed'
      || !retry.ok || JSON.stringify(calls) !== JSON.stringify(expectedCalls)
      || JSON.stringify(retry.targetedPcs) !== JSON.stringify(['pc-failed'])
      || JSON.stringify(retry.skippedSucceededPcs) !== JSON.stringify(['pc-success'])
      || failedPc?.status !== 'succeeded' || successfulPc?.status !== 'succeeded') {
      const reason = `expected failed PC to resume at doctor and successful PC to be skipped; observed ${JSON.stringify({ initial, retry, calls })}`;
      return simWorldFailure(reason, reason);
    }

    ctx.recorder.event('ops.promise-kept-core-findings-c1', {
      preserved: true,
      targetedPcs: retry.targetedPcs,
      skippedSucceededPcs: retry.skippedSucceededPcs,
      calls,
    });
    return { ok: true };
  },
}];
