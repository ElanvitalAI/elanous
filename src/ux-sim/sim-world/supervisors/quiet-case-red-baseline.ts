import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { closeFailure, failures, recordFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'QUIET-CASE-RED-BASELINE',
    title: 'A report arriving during closure stays open',
    async run(ctx) {
      const root = ctx.universeRoot;
      const message = 'report racing with closure';
      const report = { kind: 'loop' as const, ref: message, evidence: 'quiet-case report' };
      const id = recordFailure(message, report, root, Date.now());
      const receipt = join(root, 'quiet-case-receipt.json');
      const at = new Date().toISOString();
      writeJsonAtomic(receipt, { graphId: message, runId: 'quiet-case-run', status: 'done', dryRun: false, startedAt: at, finishedAt: at });
      const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
      const lock = join(dir, 'conductor.lock');
      writeJsonAtomic(lock, { run: 'report-arrived-during-close', at });
      try {
        const pending = await closeFailure(id, `test green ${receipt}`, root);
        if (pending.closed !== undefined || !pending.pendingProof) return simWorldFailure('closure was not queued');
        recordFailure(message, report, root, Date.now());
      } finally {
        rmSync(lock, { force: true });
      }
      await sweepFailures(root);
      const rows = failures(root);
      ctx.recorder.event('quiet-case.report-during-close', { status: rows[0]?.status, count: rows[0]?.count });
      if (rows.length !== 1 || rows[0]?.count !== 2 || rows[0]?.closed !== undefined) {
        return simWorldFailure('a report arriving during closure must remain open', JSON.stringify(rows));
      }
      return { ok: true };
    },
  },
];
