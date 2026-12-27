import { Database } from 'bun:sqlite';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import { failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { ledgerPath, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-INCIDENT-STAYS-OPEN-ON-BOARD-ERROR',
  title: 'A refused board write keeps the landed recovery incident open',
  async run(ctx) {
    const old = process.env.ELANOUS_STATE_DIR, oldSource = process.env.ELANOUS_STATE_DIR_SOURCE;
    const errors: string[] = [];
    const check = (part: string, expected: unknown, actual: unknown) => {
      if (!Bun.deepEquals(expected, actual)) errors.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    };
    try {
      for (const waiting of [false, true]) {
        const root = mkdtempSync(join(ctx.universeRoot, 'board-refuses-'));
        process.env.ELANOUS_STATE_DIR = root;
        process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
        setElanousConfigDir(root); resetEffectiveInstanceRoot();
        try {
          const { id } = await submitFailure('Worker stopped responding after heartbeat was lost', { kind: 'loop', signature: 'board-write' }, root);
          const sweep = () => sweepFailures(root, Date.now(), { brain: async () => 'P0 medium STRUCTURAL' });
          await sweep();
          const cell = 'FU-RECOVERY-' + id;
          const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
          const ledger = readLedger({ dir });
          const goal = ledger.goals[cell]!;
          Object.assign(goal, { status: 'done', pr: 42, greenReceipt: 'test green landed-42' });
          writeJsonAtomic(ledgerPath({ dir }), ledger);
          writeJsonAtomic(join(root, 'land-graph', 'cell-link-state.json'), { done: { 42: true } });
          writeJsonAtomic(join(root, 'loop-agents', 'judge-butler', 'pr-facts.json'), {});
          if (waiting) appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...failures(root).find(r => r.id === id), pendingProof: 'test green earlier' }) + '\n');
          const db = new Database(join(root, 'release', 'features.sqlite'));
          db.exec("CREATE TRIGGER refuse_recovery BEFORE UPDATE ON assignments BEGIN SELECT RAISE(ABORT, 'board refused write'); END");
          await sweep();
          const first = failures(root).find(r => r.id === id)!;
          const label = waiting ? 'waiting proof' : 'new green receipt';
          check(`C1 ${label} stays open with the write error`, { open: true, error: true }, { open: first.closed === undefined, error: first.error?.includes('board refused write') ?? false });
          check(`U1 ${label} leaves the real landed board unfinished`, false, listChecklist(goal.version).items.find(i => i.id === cell)?.status === 'done');
          db.exec("DROP TRIGGER refuse_recovery; CREATE TRIGGER refuse_recovery BEFORE UPDATE ON assignments BEGIN SELECT RAISE(ABORT, 'board refused retry'); END");
          await sweep();
          const second = failures(root).find(r => r.id === id)!;
          check(`C1 ${label} retries the refused board write`, { open: true, error: true }, { open: second.closed === undefined, error: second.error?.includes('board refused retry') ?? false });
          db.exec('DROP TRIGGER refuse_recovery'); db.close();
          await sweep(); await sweep();
          const closed = failures(root).find(r => r.id === id)!;
          const board = listChecklist(goal.version);
          check(`E1 ${label} writes the board and closes exactly once`, { status: 'done', transitions: 1, closures: 1, closed: true, error: false }, {
            status: board.items.find(i => i.id === cell)?.status,
            transitions: board.history.filter(h => h.field === 'status' && h.to === 'done' && h.id === cell).length,
            closures: readFileSync(join(root, 'failure-inbox.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(row => row.id === id && row.closed !== undefined).length,
            closed: closed.closed !== undefined, error: !!closed.error,
          });
        } catch (error) { errors.push(`C1 ${waiting ? 'waiting proof' : 'new receipt'} completes the real sweep: expected successful observation, observed ${String(error)}`); }
        finally { rmSync(root, { recursive: true, force: true }); }
      }
    } finally {
      resetElanousConfigDir();
      if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old;
      if (oldSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = oldSource;
      resetEffectiveInstanceRoot();
    }
    return errors.length ? { ok: false, reason: errors.join('\u2028'), diff: errors.join('\u2028') } : { ok: true };
  },
}];
