import { join } from 'node:path';
import { findSameHeadPregateReceipt, pregateLaneDir, writePregateReceipt } from '../../../kit/receipt/index.js';
import { trainReceipt } from '../../../land-graph/train/live.js';
import { simWorldScenarios as worker } from '../ops/spot-train-shard-worker.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-49205-PROOF',
  title: 'Verify spot shard dispatch and the repaired train head receipt',
  async run(ctx) {
    const result = await worker[0]!.run(ctx);
    if (!result.ok) return result;

    const root = ctx.universeRoot;
    const pr = 49205;
    const head = '49205abcdef0123456789abcdef0123456789abc';
    const mark = { pr, head, host: 'worker', status: 'LIGHT_PASS_NOT_FULL_GATE' };
    const dir = join(pregateLaneDir('PREGATE-GREEN', root), '49205-49205abcdef0-worker');
    writePregateReceipt(dir, { ...mark, steps: [{ name: 'focused', exit: 0 }] }, mark);
    const deps = { stateRoot: root, receipt: (number: number, sha: string) => findSameHeadPregateReceipt(root, number, sha) };
    const matched = trainReceipt(deps, pr, head)?.dir === dir;
    const stale = trainReceipt(deps, pr, '49205abcdef0123456789abcdef0123456789abd');
    ctx.recorder.event('train-receipt', { pr, matched, stale: !!stale });
    return matched && !stale ? { ok: true }
      : simWorldFailure(JSON.stringify({ matched, stale }), 'Only the full measured head may use this receipt');
  },
}];
