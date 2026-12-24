// Synthetic exercise only: the historical PR head is not supplied by this scene.
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import type { SimWorldScenario } from '../types.js';
import { fail, wake, yellow } from './judge-binding.js';
import { declared, side, withCriterion } from './judge-sim-receipt.js';

const scene = 'UPDATE-ALL-RETIRED-OP-SEAT-BATON';
const cell = 'SYNTHETIC-RECEIPT-CELL';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-481613',
  title: 'Actual dual-engine receipts permit the next judge tick',
  async run(ctx) {
    const summaries = [];
    let head: string | null = null;
    for (const seed of [1, 2, 3, 4, 5]) {
      // Kernel measures the current checkout and writes its actual sourceHead; never relabel it as the historical head.
      const measuredHead = (await import('node:child_process')).execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      const runId = `48487-${measuredHead.slice(0, 12)}-s${seed}-${scene}`;
      const summary = await runSimWorlds({ worldId: 'ops', seed, engine: 'both', only: scene, expectBaseFile: null,
        stateRoot: join(ctx.universeRoot, 'measured'), runId, isolate: 'inline' });
      if (!summary.ok || summary.sourceHead !== measuredHead || summary.scenarios.length !== 2 ||
          summary.scenarios.some(r => r.verdict !== 'pass' || r.seed !== seed || r.scenario !== scene))
        return fail('receipt', `seed ${seed} did not produce two passing same-head receipts`);
      head = measuredHead;
      summaries.push({ runId, summary });
    }
    const pr = { ...declared(48487, cell), landedHead: head! };
    const c = withCriterion(yellow(cell, '#48487'), `${scene} sim world receipts, five seeds and both engines`);
    const before = await wake(ctx, 'before', ctx.engine, [c], [pr], [], undefined, side([]), { ports: { simSourceAt: (h, path) => { try { return require('node:child_process').execFileSync('git', ['show', `${h}:${path}`], { encoding: 'utf8' }); } catch { return null; } } } });
    if (before.signed.length !== 0 || !before.refused[cell]) return fail('missing-signed', JSON.stringify(before));
    const after = await wake(ctx, 'after', ctx.engine, [c], [pr], [], undefined, side(summaries), { ports: { simSourceAt: (h, path) => { try { return require('node:child_process').execFileSync('git', ['show', `${h}:${path}`], { encoding: 'utf8' }); } catch { return null; } } } });
    if (JSON.stringify(after.signed) !== '["SYNTHETIC-RECEIPT-CELL"]' || !after.evidence[cell]?.includes('시드 5·graph+legacy·regression 0'))
      return fail('not-signed', JSON.stringify(after));
    ctx.recorder.event('tc-mail-481613.synthetic', { measuredHead: head, runs: summaries.length, signed: after.signed });
    return { ok: true };
  },
}];
