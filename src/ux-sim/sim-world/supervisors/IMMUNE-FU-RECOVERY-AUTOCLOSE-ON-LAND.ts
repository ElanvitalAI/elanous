import assert from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import { failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { ledgerPath, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { listChecklist, setItem } from '../../../release-loop/checklist.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IMMUNE-FU-RECOVERY-AUTOCLOSE-ON-LAND',
  title: 'Only the linked repair landing completes the recovery cell',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, `recovery-land-${ctx.seed}-`));
    const old = process.env.ELANOUS_STATE_DIR;
    try {
      process.env.ELANOUS_STATE_DIR = root;
      setElanousConfigDir(root);
      resetEffectiveInstanceRoot();
      const report = () => submitFailure(`Worker stopped responding in seed ${ctx.seed}`, { kind: 'loop' }, root);
      const { id } = await report();
      assert.equal((await report()).id, id);
      const cell = 'FU-RECOVERY-' + id;
      const sweep = () => sweepFailures(root, Date.now(), { brain: async () => 'P0 medium STRUCTURAL' });
      await sweep();
      assert.deepEqual(failures(root).map(({ id, count, cell, verdict }) => ({ id, count, cell, verdict })), [{ id, count: 2, cell, verdict: 'STRUCTURAL' }]);
      const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
      const ledger = readLedger({ dir });
      const goal = ledger.goals[cell]!;
      const board = () => listChecklist(goal.version);
      assert.deepEqual(board().items.map(i => i.id), [cell]);
      assert.throws(() => setItem(goal.version, cell, { status: 'done' }, 'RECOVERY'), /judge/);
      setItem(goal.version, cell, { evidence: 'First attempt' }, 'RECOVERY');

      // A silent worker is reported failed by the conductor. The inbox reissues the same goal.
      goal.status = 'failed';
      writeJsonAtomic(ledgerPath({ dir }), ledger);
      await sweep();
      await sweep();
      const retry = readLedger({ dir });
      assert.equal(retry.goals[cell]?.status, 'verified');
      Object.assign(retry.goals[cell]!, { status: 'done', pr: 42 });
      writeJsonAtomic(ledgerPath({ dir }), retry);
      writeJsonAtomic(join(root, 'loop-agents', 'judge-butler', 'pr-facts.json'), {});
      const land = (pr: number) => writeJsonAtomic(join(root, 'land-graph', 'cell-link-state.json'), { done: { [pr]: true } });
      land(41);
      await sweep();
      assert.notEqual(board().items[0]?.status, 'done');
      assert.equal(failures(root)[0]?.closed, undefined);
      land(42);
      await sweep();
      await sweep();
      assert.equal(failures(root)[0]?.error, undefined);
      assert.deepEqual(board().items.map(({ id, status, evidence }) => ({ id, status, evidence })), [{ id: cell, status: 'done', evidence: 'First attempt\nPR merged #42' }]);
      assert.equal((board().history.filter(h => h.field === 'status' && h.to === 'done')).length, 1);
      assert.deepEqual(failures(root).map(({ id, status, proof }) => ({ id, status, proof })), [{ id, status: 'closed', proof: 'PR merged #42' }]);
    } finally {
      resetElanousConfigDir();
      if (old === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = old;
      resetEffectiveInstanceRoot();
      rmSync(root, { recursive: true, force: true });
    }
    return { ok: true };
  },
}];
