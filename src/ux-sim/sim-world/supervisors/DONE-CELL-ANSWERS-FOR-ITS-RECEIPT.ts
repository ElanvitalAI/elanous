import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import { failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { ledgerPath, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { listChecklist, setItem } from '../../../release-loop/checklist.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DONE-CELL-ANSWERS-FOR-ITS-RECEIPT',
  title: 'A done recovery cell answers only for its own merged PR',
  async run(ctx) {
    const old = process.env.ELANOUS_STATE_DIR, source = process.env.ELANOUS_STATE_DIR_SOURCE;
    const errors: string[] = [];
    try {
      for (const [part, evidence] of [['C1 missing', 'no receipt'], ['C1 different', 'PR merged #41'], ['E1 same', 'PR merged #42'], ['U1 real sweep', 'PR merged #41']] as const) {
        const root = mkdtempSync(join(ctx.universeRoot, 'done-receipt-'));
        try {
          process.env.ELANOUS_STATE_DIR = root;
          process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
          setElanousConfigDir(root);
          resetEffectiveInstanceRoot();
          const sweep = () => sweepFailures(root, Date.now(), { brain: async () => 'P0 medium STRUCTURAL' });
          const { id } = await submitFailure('Worker stopped responding', { kind: 'loop', signature: 'receipt-test' }, root);
          await sweep();
          const cell = 'FU-RECOVERY-' + id;
          const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
          const ledger = readLedger({ dir });
          const goal = ledger.goals[cell]!;
          Object.assign(goal, { status: 'done', pr: 42 });
          writeJsonAtomic(ledgerPath({ dir }), ledger);
          writeJsonAtomic(join(root, 'loop-agents', 'judge-butler', 'pr-facts.json'), {});
          writeJsonAtomic(join(root, 'land-graph', 'cell-link-state.json'), { done: { 42: true } });
          // First landing is the real product write that makes the cell done.
          await sweep();
          setItem(goal.version, cell, { evidence }, 'RECOVERY');
          const board = () => listChecklist(goal.version);
          const before = board();
          // Simulate a crash after the board write but before the inbox write.
          const inbox = join(root, 'failure-inbox.jsonl');
          const rows = readFileSync(inbox, 'utf8').trim().split('\n').map(line => JSON.parse(line));
          const row = rows.filter(r => r.id === id).at(-1)!;
          delete row.closed; delete row.proof; delete row.pendingProof; delete row.error;
          row.status = 'fixing';
          writeFileSync(inbox, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
          await sweep();
          const result = failures(root).find(r => r.id === id)!;
          const unchanged = Bun.deepEquals(board(), before);
          const ok = evidence === 'PR merged #42'
            ? result.status === 'closed' && result.proof === evidence && unchanged
            : result.status !== 'closed' && !result.closed && !!result.error?.includes(cell) && unchanged;
          if (!ok) errors.push(`${part}: expected ${evidence === 'PR merged #42' ? 'closed with PR merged #42 and unchanged board' : `open with retryable error naming ${cell} and unchanged board`}, observed status=${result.status} proof=${result.proof} error=${result.error} boardUnchanged=${unchanged}`);
          if (evidence !== 'PR merged #42' && result.status !== 'closed') {
            setItem(goal.version, cell, { evidence: 'PR merged #42' }, 'RECOVERY');
            await sweep();
            const retried = failures(root).find(r => r.id === id);
            if (retried?.status !== 'closed' || retried.proof !== 'PR merged #42')
              errors.push(`${part} retry: expected closed with PR merged #42 after reconciliation, observed status=${retried?.status} proof=${retried?.proof} error=${retried?.error}`);
          }
          if (evidence === 'PR merged #42') {
            const again = board();
            const second = readFileSync(inbox, 'utf8').trim().split('\n').map(line => JSON.parse(line));
            const replay = second.filter(r => r.id === id).at(-1)!;
            delete replay.closed; delete replay.proof; delete replay.pendingProof; delete replay.error;
            replay.status = 'fixing';
            writeFileSync(inbox, second.map(r => JSON.stringify(r)).join('\n') + '\n');
            await sweep();
            const replayed = failures(root).find(r => r.id === id);
            if (!Bun.deepEquals(board(), again) || replayed?.status !== 'closed' || replayed.proof !== evidence)
              errors.push(`E1 twice: expected closed with PR merged #42 and unchanged board, observed status=${replayed?.status} proof=${replayed?.proof} boardUnchanged=${Bun.deepEquals(board(), again)}`);
          }
        } catch (error) { errors.push(`${part}: expected completed real sweep, observed ${String(error)}`); }
        finally { rmSync(root, { recursive: true, force: true }); }
      }
      if (errors.length) throw Error(errors.join('\u2028'));
      return { ok: true };
    } finally {
      resetElanousConfigDir();
      if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old;
      if (source === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = source;
      resetEffectiveInstanceRoot();
    }
  },
}];
