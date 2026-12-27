// Synthetic receipts exercise the land tick; they do not assert a live pregate result.
import { diskShort } from '../../../res-graphs/machine-lifecycle.js';
import { workNext } from '../../../steward/space/work-next.js';
import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-57609-PROOF',
  title: 'Merged work-pull behavior and same-head landing admission for PR 57609',
  async run(ctx) {
    // Exercise the merged work-pull entry point with a waiting landed cell and a fresh cell.
    for (const lane of ['judge', 'evidence'] as const) {
      const cells = [
        { id: 'WAITING', title: 'waiting', status: 'yellow', owner: 'HAND-1', updatedAt: '2026-11-01T00:00:00Z' },
        { id: 'FRESH', title: 'fresh', status: 'yellow', updatedAt: '2026-11-02T00:00:00Z' },
      ];
      const claims: string[] = [];
      const deps = {
        now: () => Date.parse('2026-12-01T03:00:00Z'), version: '0.4.20', cells: () => cells,
        lanes: () => ({ cells: { WAITING: lane } }),
        waitOf: (c: { id: string }) => c.id === 'WAITING' ? 'awaiting-verdict' as const : null,
        scopeOf: () => 'TC', lastActiveMs: () => undefined, isCoordinator: () => false, isJudge: () => false,
        swap: (id: string) => { claims.push(id); return { outcome: 'swapped' as const }; },
      };
      const handoff = workNext('HAND-1', { ...deps, prDone: () => 'push changes' });
      const expected = lane === 'judge' ? 'awaiting judge review' : 'attach evidence only';
      if (handoff.code !== 4 || !handoff.line.includes(expected) || claims.length !== 0)
        return { ok: false, diff: `${lane}: missing landed handoff` };
      const next = workNext('HAND-1', { ...deps, prDone: () => null });
      if (next.code !== 0 || next.cell.id !== 'FRESH' || claims.join() !== 'FRESH')
        return { ok: false, diff: `${lane}: waiting work blocked the fresh cell` };
    }
    if (!diskShort({ measuredAt: '2026-12-21T02:01:00Z', diskPercent: 85, outcome: 'not-ready', failed: ['disk'] }) ||
        diskShort({ measuredAt: '2026-12-21T02:02:00Z', diskPercent: 40, outcome: 'not-ready', failed: ['gh'] }))
      return { ok: false, diff: 'disk readiness classification regressed' };

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 57609, head: 'b'.repeat(40), receiptHead: 'a'.repeat(40),
        files: ['src/steward/space/work-next.ts', 'src/res-graphs/machine-lifecycle.ts'] });
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size !== 0)
        return { ok: false, diff: 'stale receipt admitted' };
      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      if (world.lastClass(pr.number) !== 'baseline-failing-focused' || world.merges.size !== 0)
        return { ok: false, diff: 'red focused receipt admitted' };
      pr.focused = { pass: 1, fail: 0 };
      world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
      await world.tick();
      if (world.lastClass(pr.number) !== 'merge-conflict' || world.merges.size !== 0)
        return { ok: false, diff: 'merge conflict admitted' };
      delete world.hooks.landResult;
      pr.head = 'c'.repeat(40);
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size !== 0)
        return { ok: false, diff: 'old receipt admitted for repaired head' };
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land.repair.57609', { merges, violations: world.violations });
      return merges === 1 && world.violations.length === 0
        ? { ok: true } : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
  },
}];
