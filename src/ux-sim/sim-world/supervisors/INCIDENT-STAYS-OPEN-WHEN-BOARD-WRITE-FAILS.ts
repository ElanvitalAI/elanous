import { Database } from 'bun:sqlite';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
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
  id: 'INCIDENT-STAYS-OPEN-WHEN-BOARD-WRITE-FAILS',
  title: 'A failed recovery board write keeps its incident open until the next watch succeeds',
  async run(ctx) {
    const old = process.env.ELANOUS_STATE_DIR, oldSource = process.env.ELANOUS_STATE_DIR_SOURCE;
    const errors: string[] = [];
    const check = (part: string, description: string, expected: unknown, actual: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(actual)) errors.push(`${part}: ${description}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    };
    try {
      for (const mode of ['new-proof', 'waiting-proof', 'successful'] as const) {
        const root = mkdtempSync(join(ctx.universeRoot, `board-${mode}-${ctx.seed}-`));
        process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
        setElanousConfigDir(root, 'flag'); resetEffectiveInstanceRoot();
        try {
          const { id } = await submitFailure('Worker stopped responding with actionable error', { kind: 'loop', signature: mode }, root);
          const sweep = () => sweepFailures(root, Date.now(), { brain: async () => 'P0 medium STRUCTURAL' });
          await sweep();
          const cell = 'FU-RECOVERY-' + id;
          const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
          const ledger = readLedger({ dir }), goal = ledger.goals[cell]!;
          Object.assign(goal, { status: 'done', pr: 42, greenReceipt: 'test green receipt' });
          writeJsonAtomic(ledgerPath({ dir }), ledger);
          writeJsonAtomic(join(root, 'land-graph/cell-link-state.json'), { done: { 42: true } });
          writeJsonAtomic(join(root, 'loop-agents/judge-butler/pr-facts.json'), {});
          if (mode === 'waiting-proof') appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...failures(root).find(r => r.id === id), pendingProof: 'test green receipt' }) + '\n');
          const db = new Database(join(root, 'release/features.sqlite'));
          if (mode !== 'successful') db.exec("CREATE TRIGGER fail_board BEFORE UPDATE ON assignments BEGIN SELECT RAISE(ABORT, 'synthetic board write failure'); END");
          await sweep();
          const row = () => failures(root).find(r => r.id === id)!;
          const board = () => listChecklist(goal.version);
          if (mode !== 'successful') {
            check('C1', `${mode} incident remains open`, undefined, row().closed);
            check('C1', `${mode} board write error remains`, true, row().error?.includes('synthetic board write failure') === true);
            check('C1', `${mode} proof remains pending`, 'test green receipt', row().pendingProof);
            check('C1', `${mode} board remains unfinished`, false, board().items.find(i => i.id === cell)?.status === 'done');
            check('U1', `${mode} real sweep preserves the incident and write error`, true, row().closed === undefined && row().error?.includes('synthetic board write failure') === true);
            db.exec('DROP TRIGGER fail_board');
            await sweep();
          }
          const part = mode === 'successful' ? 'E1' : 'C1';
          check(part, `${mode} incident closes`, 'closed', row().status);
          const closedRevisions = readFileSync(join(root, 'failure-inbox.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(r => r.id === id && r.closed !== undefined);
          check(part, `${mode} incident closes exactly once`, 1, closedRevisions.length);
          check(part, `${mode} error clears after success`, undefined, row().error);
          check(part, `${mode} board completes`, 'done', board().items.find(i => i.id === cell)?.status);
          check(part, `${mode} board closes exactly once`, 1, board().history.filter(h => h.id === cell && h.field === 'status' && h.to === 'done').length);
          check('U1', `${mode} shipped sweep changed the real board and incident`, true, row().closed !== undefined && board().items.find(i => i.id === cell)?.status === 'done');
          db.close();
        } catch (e) { errors.push(`${mode === 'successful' ? 'E1' : 'C1'}: ${mode} expected a measurable sweep, observed ${String(e)}`); }
        finally { rmSync(root, { recursive: true, force: true }); }
      }
    } finally {
      resetElanousConfigDir();
      if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old;
      if (oldSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = oldSource;
      resetEffectiveInstanceRoot();
    }
    return errors.length ? { ok: false, diff: errors.join('\u2028') } : { ok: true };
  },
}];
