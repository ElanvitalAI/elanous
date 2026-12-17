import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

const pr = (number: number): PrInfo => ({
  number, head: String(number).padStart(40, 'a'), base: 'main', state: 'OPEN', draft: false,
  title: 'Ordinary change', author: 'fixture', files: [`src/module-${number}.ts`],
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-DECIDE-P0-FIRST',
  title: 'P0 takes the first decision ahead of 22 budget parks in inline and fanout ticks',
  async run(ctx) {
    for (const mode of ['inline', 'fanout']) for (const marker of ['title', 'label']) {
      const prs = Array.from({ length: 40 }, (_, i) => pr(i + 1));
      const measured: number[] = [];
      let ms = 0;
      let cost = 10_000;
      const spend = (n: number) => { measured.push(n); ms += cost; };
      const deps: LandDeps = {
        stateRoot: join(ctx.universeRoot, mode, marker), mode: 'live', slots: 2,
        now: () => new Date('2026-12-10T12:00:00Z'), clock: () => ms, decideBudgetSec: 180,
        listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
        orderPriority: /\bp0\b/iu,
        incremental: {
          mainSha: () => 'b'.repeat(40), mainChangedFiles: () => new Set(), receiptFingerprint: () => 'none',
        },
        receipt: n => { spend(n); return null; }, olderReceiptHead: () => null,
        focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { throw new Error('Unexpected landing'); }, post: () => {}, record: () => {},
        factsDesk: mode === 'fanout' ? {
          collect: () => [], open: () => [],
          submit: ({ pr }) => {
            spend(pr.number);
            return { key: String(pr.number), reused: false, terminal: false, status: 'queued' };
          },
        } : undefined,
      };
      const cold = await tickLand(deps);
      const parks = cold.decisions.filter(d => d.why === 'decide budget 180 s spent · re-decide next tick').length;
      prs.push(...Array.from({ length: 271 }, (_, i) => pr(41 + i)));
      prs.push(marker === 'title' ? { ...pr(45113), title: '[P0] Fix landing' } : { ...pr(45113), labels: ['p0'] });
      measured.length = 0;
      const warm = await tickLand(deps);
      const first = warm.decisions[0];
      const actual = { mode, marker, parks, first: first?.pr, why: first?.why, measured: measured[0],
        count: measured.length, deferred: warm.budget?.deferredDecides };
      ctx.recorder.event('land.decide.priority', actual);
      if (parks !== 22 || first?.pr !== 45113 || measured[0] !== 45113 || measured.length !== 18
        || !warm.budget?.deferredDecides
        || first.why !== (mode === 'inline' ? 'no same-head receipt' : 'facts gathering on gate-desk (fanout)')) {
        return { ok: false, diff: JSON.stringify(actual) };
      }

      // Drain remaining inline work, then replay the same 312 heads with a full cache.
      if (mode === 'inline') {
        cost = 0;
        await tickLand(deps);
        measured.length = 0;
        const replay = await tickLand(deps);
        const reuse = { decisions: replay.decisions.length, measurements: measured.length };
        ctx.recorder.event('land.decide.replay', reuse);
        if (reuse.decisions !== 312 || reuse.measurements !== 0 || replay.decisions.some(d => d.cls !== 'no-receipt')) {
          return { ok: false, diff: JSON.stringify(reuse) };
        }
      }
    }
    return { ok: true };
  },
}];
