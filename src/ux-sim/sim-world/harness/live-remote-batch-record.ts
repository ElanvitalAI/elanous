import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { sendRemotePodRun } from '../../../harness/self-send-remote.js';
import { loadRunLedger } from '../../../self-implement/run-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-REMOTE-BATCH-RECORD',
  title: 'A live remote batch records its run id and both distinct hosts',
  async run(ctx) {
    const ledgerDir = join(ctx.universeRoot, `live-remote-batch-s${ctx.seed}`);
    mkdirSync(ledgerDir, { recursive: true });
    try {
      const runId = `run-batch-s${ctx.seed}-966c0266`;
      const originHost = `hq-origin-${ctx.seed}`;
      const executionHost = `worker-msb${ctx.seed}`;
      const card = { id: `ta-s${ctx.seed}`, runId, parentHost: { host: executionHost } };

      const receipt = sendRemotePodRun(
        card,
        runId,
        { memo: 'live batch check', readWait: '0' },
        () => ({ status: 0, stdout: 'Pod 조각에 감독 메모 기록: task-ok\n', stderr: '' }),
        { originHost, ledgerDir },
      );

      const ledger = loadRunLedger(runId, ledgerDir) ?? [];
      const entry = ledger.find(row => row.event === 'remote-batch-run');
      ctx.recorder.event('harness.live-remote-batch-record', {
        seed: ctx.seed,
        runRecord: receipt.runRecord,
        ledgerEntries: ledger.length,
      });

      if (
        receipt.runRecord.runId !== runId ||
        receipt.runRecord.originHost !== originHost ||
        receipt.runRecord.executionHost !== executionHost ||
        !entry ||
        entry.data.originHost !== originHost ||
        entry.data.executionHost !== executionHost
      ) {
        return {
          ok: false,
          reason: 'Live remote batch path did not record runId and distinct hosts in the ledger',
          diff: JSON.stringify({ runRecord: receipt.runRecord, ledger }),
        };
      }
      return { ok: true };
    } finally {
      rmSync(ledgerDir, { recursive: true, force: true });
    }
  },
}];
