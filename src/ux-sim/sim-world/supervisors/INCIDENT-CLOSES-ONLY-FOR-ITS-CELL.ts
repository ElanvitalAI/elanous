import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import { failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { ledgerPath, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INCIDENT-CLOSES-ONLY-FOR-ITS-CELL',
  title: 'A landed repair closes only its own incident and cell',
  async run(ctx) {
    const old = process.env.ELANOUS_STATE_DIR, source = process.env.ELANOUS_STATE_DIR_SOURCE;
    const errors: string[] = [];
    try {
      for (const kind of ['goal', 'cell', 'root', 'cause', 'linked'] as const) {
        const part = kind === 'linked' ? 'E1/U1 linked sweep' : `C1/U1 ${kind} mismatch`;
        const root = mkdtempSync(join(ctx.universeRoot, 'incident-link-'));
        try {
          process.env.ELANOUS_STATE_DIR = root;
          process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
          setElanousConfigDir(root);
          resetEffectiveInstanceRoot();
          const { id } = await submitFailure(`Worker ${kind} failed with an error`, { kind: 'loop', evidence: 'worker exited with error 7' }, root);
          const sweep = () => sweepFailures(root, Date.now(), { brain: async () => 'P0 medium STRUCTURAL' });
          await sweep();
          const cell = 'FU-RECOVERY-' + id;
          const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
          const ledger = readLedger({ dir });
          const goal = ledger.goals[cell];
          if (!goal) throw Error(`expected generated goal ${cell}, observed missing`);
          const version = goal.version;
          Object.assign(goal, { status: 'done', pr: 42, ...(kind === 'cause' || kind === 'linked' ? { turn: { at: goal.at } } : {}), ...(kind === 'linked' ? { cause: 'src/worker.ts — it never waited' } : {}) });
          if (kind === 'goal') goal.id = 'FU-RECOVERY-OTHER';
          writeJsonAtomic(ledgerPath({ dir }), ledger);
          if (kind === 'cell') appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...failures(root).find(r => r.id === id), cell: 'FU-RECOVERY-OTHER' }) + '\n');
          writeJsonAtomic(join(root, 'loop-agents', 'judge-butler', 'pr-facts.json'), {});
          writeJsonAtomic(join(root, 'land-graph', 'cell-link-state.json'), { done: { 42: true } });
          if (kind === 'root') {
            process.env.ELANOUS_STATE_DIR = mkdtempSync(join(ctx.universeRoot, 'other-instance-'));
            process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
            setElanousConfigDir(process.env.ELANOUS_STATE_DIR);
            resetEffectiveInstanceRoot();
          }
          await sweep();
          const row = failures(root).find(r => r.id === id);
          if (kind === 'root') {
            process.env.ELANOUS_STATE_DIR = root;
            process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
            setElanousConfigDir(root);
            resetEffectiveInstanceRoot();
          }
          const board = listChecklist(version).items.find(i => i.id === cell);
          const observed = { status: row?.status, closed: row?.closed !== undefined, error: row?.error, board: board?.status, proof: row?.proof };
          if (kind === 'linked') {
            if (row?.status !== 'closed' || row.proof !== 'PR merged #42' || board?.status !== 'done')
              errors.push(`${part}: expected closed with PR merged #42 and board done, observed ${JSON.stringify(observed)}`);
          } else if (row?.closed !== undefined || row?.status === 'closed' || !row?.error?.toLowerCase().includes(kind) || (board && board.status === 'done')) {
            errors.push(`${part}: expected open with ${kind} mismatch error and board not done, observed ${JSON.stringify(observed)}`);
          }
        } catch (error) {
          errors.push(`${part}: expected a measured sweep outcome, observed ${String(error)}`);
        } finally { rmSync(root, { recursive: true, force: true }); }
      }
    } finally {
      resetElanousConfigDir();
      if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old;
      if (source === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = source;
      resetEffectiveInstanceRoot();
    }
    return errors.length ? { ok: false, reason: errors.join('\u2028'), diff: errors.join('\u2028') } : { ok: true };
  },
}];
