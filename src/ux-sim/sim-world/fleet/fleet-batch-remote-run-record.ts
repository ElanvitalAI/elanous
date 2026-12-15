import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { loadRunLedger } from '../../../self-implement/run-ledger.js';
import { loadFleetBatchPolicy, runFleetBatch, type BatchRemoteDispatch, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import { withRemoteBatchRunRecord } from '../../../worker/fleet-batch-run-record.js';
import type { SimWorldScenario } from '../types.js';

// CHILD-HARNESS-BATCH-REMOTE-SPAWN-8 — a placed `eln fleet batch` run leaves a remote-batch-run row naming its run id,
// the originating host and the distinct execution host. Only the SSH boundary is a stand-in.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-HARNESS-BATCH-REMOTE-SPAWN-8',
  title: 'A placed batch run records its run id, originating host and each distinct execution host',
  async run(ctx) {
    const ledgerDir = join(ctx.universeRoot, `fleet-batch-run-record-s${ctx.seed}`);
    mkdirSync(ledgerDir, { recursive: true });
    try {
      const runId = `batch-${ctx.seed}-mq1z`;
      const hqFleet: RunFleetBatchInput['fleet'] = {
        async spawn() { throw new Error('HQ must never spawn'); },
        async collect() { throw new Error('HQ must never collect'); },
        async stop() { throw new Error('HQ must never stop a local child'); },
      };
      const ssh: BatchRemoteDispatch = {
        leaseMs: 1,
        async ready() { return true; },
        async run(host, goal) {
          if (host === 'worker-a') return { state: 'lost', detail: 'worker connection closed' };
          return { state: 'finished', envelope: { id: goal.id!, goal: goal.goal, lane: 'lane:g1', workerId: 'child-1', state: 'done', summary: 'Completed', left: [] } };
        },
      };
      const batch = (originHost: string) => runFleetBatch({
        goals: [{ goal: 'Build feature' }], kind: 'child-harness', fleet: hqFleet,
        remote: withRemoteBatchRunRecord(ssh, { runId, originHost, ledgerDir }),
        host: { hostname: 'hq', totalRamMb: 4096, freeRamMb: 0, cpus: 4, load1: 4 }, hqHost: 'hq', hqIdentity: 'hq',
        byHost: { 'worker-a': { idle: 3, working: 0 }, 'worker-b': { idle: 2, working: 0 } },
        eligibleRemoteHosts: ['worker-a', 'worker-b'],
        policy: loadFleetBatchPolicy(),
        sleep: async () => {},
      });

      const placed = await batch('hq');
      const rows = (loadRunLedger(runId, ledgerDir) ?? []).filter((row) => row.event === 'remote-batch-run')
        .map((row) => [row.data.runId, row.data.originHost, row.data.executionHost, row.data.state]);
      ctx.recorder.event('fleet.remote-batch-run', { runId, rows, envelopes: placed.envelopes });
      const expected = [[runId, 'hq', 'worker-a', 'lost'], [runId, 'hq', 'worker-b', 'finished']];
      const envelope = [placed.envelopes[0]?.state, placed.envelopes[0]?.summary];
      const expectedEnvelope = ['done', 'worker-a lease expired: worker connection closed · worker-b: Completed'];
      if (JSON.stringify(rows) !== JSON.stringify(expected) || JSON.stringify(envelope) !== JSON.stringify(expectedEnvelope)) {
        return { ok: false, reason: 'Placed batch did not record one remote-batch-run row per execution host', diff: JSON.stringify({ expected, rows, envelope }) };
      }

      // A run that would name the same host as origin and executor records nothing and keeps the batch result.
      rmSync(ledgerDir, { recursive: true, force: true });
      mkdirSync(ledgerDir, { recursive: true });
      const same = await batch('worker-b');
      const sameEnvelope = [same.envelopes[0]?.state, same.envelopes[0]?.summary];
      const sameRows = (loadRunLedger(runId, ledgerDir) ?? []).filter((row) => row.event === 'remote-batch-run' && row.data.executionHost === 'worker-b');
      if (sameRows.length !== 0 || JSON.stringify(sameEnvelope) !== JSON.stringify(expectedEnvelope)) {
        return { ok: false, reason: 'Same-host record was written or changed the batch result', diff: JSON.stringify({ sameRows, sameEnvelope }) };
      }
      return { ok: true };
    } finally {
      rmSync(ledgerDir, { recursive: true, force: true });
    }
  },
}];
