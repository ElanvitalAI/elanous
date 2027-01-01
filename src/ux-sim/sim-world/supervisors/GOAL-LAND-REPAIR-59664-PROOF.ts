import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadRunLedger } from '../../../self-implement/run-ledger.js';
import { withRemoteBatchRunRecord, type FleetBatchRemoteRunRecord } from '../../../worker/fleet-batch-run-record.js';
import type { BatchRemoteDispatch } from '../../../worker/fleet-batch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const RUN_ID = 'land-repair-59664-proof';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-59664-PROOF',
  title: 'PR #59664 preserves remote batch records with both lease and activity contracts',
  async run(ctx) {
    const ledgerDir = join(ctx.universeRoot, 'ledger');
    mkdirSync(ledgerDir, { recursive: true });
    let activity = 0;
    const seen: { lease: unknown; callback: boolean }[] = [];
    const remote: BatchRemoteDispatch = {
      leaseMs: 1_000,
      async ready() { return true; },
      async run(host, goal, _signal, _renewClaim, callback, lease) {
        seen.push({ lease, callback: typeof callback === 'function' });
        callback?.();
        if (goal.id === 'lost') throw new Error('synthetic transport loss');
        return {
          state: 'finished' as const,
          envelope: { id: goal.id!, goal: goal.goal, lane: 'proof', workerId: 'child-proof', state: 'done' as const, summary: `${host}: completed`, left: [],
          },
        };
      },
    };
    const wrapped = withRemoteBatchRunRecord(remote, { runId: RUN_ID, originHost: 'hq', ledgerDir });
    await wrapped.run('worker-a', { id: 'fixed', goal: 'record fixed lease' }, undefined, undefined, () => { activity++; }, 'lease-fixed');
    await wrapped.run('worker-a', { id: 'callback', goal: 'preserve activity callback' }, undefined, undefined, () => { activity++; });
    try {
      await wrapped.run('worker-a', { id: 'lost', goal: 'record failed transport' });
      return simWorldFailure('lost dispatch unexpectedly succeeded', 'a failed remote read must not become success');
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'synthetic transport loss') {
        return simWorldFailure(String(error), 'the original transport failure must remain visible');
      }
    }

    const rows = (loadRunLedger(RUN_ID, ledgerDir) ?? [])
      .filter(row => row.event === 'remote-batch-run')
      .map(row => row.data as unknown as FleetBatchRemoteRunRecord);
    const fixed = rows.find(row => row.goalId === 'fixed');
    const callback = rows.find(row => row.goalId === 'callback');
    const lost = rows.find(row => row.goalId === 'lost');
    const ok = rows.length === 3
      && fixed?.state === 'finished' && fixed.lease === 'lease-fixed'
      && callback?.state === 'finished' && typeof callback.lease === 'string' && callback.lease.length > 0
      && lost?.state === 'lost'
      && seen.length === 3 && seen[0]?.lease === 'lease-fixed' && seen[1]?.callback === true
      && activity === 2;
    ctx.recorder.event('land-repair.59664', { rows: rows.length, states: rows.map(row => row.state), activity });
    return ok ? { ok: true } : simWorldFailure(JSON.stringify({ rows, seen, activity }), 'merged remote lease and activity behaviour mismatch');
  },
}];
