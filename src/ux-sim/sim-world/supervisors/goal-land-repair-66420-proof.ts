import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import { submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { ledgerPath, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { simWorldScenarios as undoScene } from './goal-case-repair-5d09cdaa-23265-1-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66420-PROOF', title: 'Recovery pins and undo shipments survive together',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'recovery');
    const old = process.env.ELANOUS_STATE_DIR;
    try {
      process.env.ELANOUS_STATE_DIR = root;
      setElanousConfigDir(root);
      resetEffectiveInstanceRoot();
      const { id } = await submitFailure('Worker stopped responding', { kind: 'loop' }, root);
      const cell = `FU-RECOVERY-${id}`;
      const sweep = () => sweepFailures(root, Date.now(), { brain: async () => 'P0 medium STRUCTURAL' });
      await sweep();
      const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
      const ledger = readLedger({ dir });
      const goal = ledger.goals[cell];
      if (!goal || goal.status !== 'verified') return simWorldFailure('initial placement missing');
      goal.files = ['src/kit/failure-inbox/index.ts', 'src/kit/fleet-conductor/graph-nodes.ts'];
      goal.status = 'failed';
      writeJsonAtomic(ledgerPath({ dir }), ledger);
      await sweep();
      await sweep();
      const retry = readLedger({ dir }).goals[cell];
      if (retry?.status !== 'verified' || JSON.stringify(retry.files) !== JSON.stringify(['src/kit/failure-inbox/index.ts', 'src/kit/fleet-conductor/graph-nodes.ts'])) return simWorldFailure('re-placement lost the pinned files');
    } finally {
      resetElanousConfigDir();
      if (old === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = old;
      resetEffectiveInstanceRoot();
    }
    return undoScene[0]!.run(ctx);
  },
}];