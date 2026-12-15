import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sweepMainCellLinks, type MergedPr, type SweepDeps } from '../../../land-graph/main-cell-link.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-TICK-CELL-LINK-SWEEP-BUDGET-PROOF',
  title: 'A slow judge leaves two merges for the next land tick',
  async run(ctx) {
    const now = new Date('2026-12-10T03:10:00Z');
    const items: ChecklistItem[] = ['A-ONE', 'B-TWO', 'C-THREE'].map(id => ({
      id, title: id, status: 'yellow', owner: 'OP', updatedAt: now.toISOString(), updatedBy: 'OP',
    }));
    const merged: MergedPr[] = items.map(({ id }, index) => ({
      number: 45001 + index, mergedAt: new Date(now.getTime() - (3 - index) * 60_000).toISOString(),
      head: '', base: 'main', draft: false, state: 'MERGED', title: `fix: ${id}`, author: 'sim', files: [], body: '',
    }));
    const attached: number[] = [];
    let closed = 0;
    let judged = 0;
    const ports: SweepDeps = {
      now: () => now,
      stateRoot: ctx.universeRoot,
      checklist: () => ({ version: '0.4.12', items }),
      listMerged: since => merged.filter(pr => pr.mergedAt >= since),
      attach: (_version, _id, number) => { attached.push(number); },
      generatorCaps: () => ({ perDay: 0, mergeSameShape: false }),
      close: () => { closed++; },
      post: () => {},
    };
    const first = await sweepMainCellLinks({
      ...ports,
      budgetMs: 5,
      doneWhen: () => {
        judged++;
        const stop = performance.now() + 15;
        while (performance.now() < stop) { /* Simulate a synchronous judge port. */ }
        return { kind: 'sign' };
      },
    });
    const checkpoint = JSON.parse(readFileSync(join(ctx.universeRoot, 'land-graph', 'cell-link-state.json'), 'utf8'));
    const saved = { deferred: first.deferred, attached: [...attached], closed, judged, checkpoint };
    ctx.recorder.event('cell-link:budget-stop', saved);
    if (first.deferred !== 2 || attached.join(',') !== '45001' || closed !== 1 || judged !== 1
      || checkpoint.cursor !== merged[0]!.mergedAt || Object.keys(checkpoint.done).join(',') !== '45001') {
      return { ok: false, diff: JSON.stringify(saved) };
    }
    const next = await sweepMainCellLinks(ports);
    const resumed = { attached, closed, deferred: next.deferred };
    ctx.recorder.event('cell-link:next-wake', resumed);
    return attached.join(',') === '45001,45002,45003' && Number(closed) === 2 && next.deferred === undefined
      ? { ok: true } : { ok: false, diff: JSON.stringify(resumed) };
  },
}];
