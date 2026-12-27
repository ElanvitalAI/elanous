import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { chunkRows } from '../../../kit/fleet-conductor/lend-policy.js';
import { simWorldScenarios as boundary } from '../fleet/CONDUCTOR-LENDS-A-CHUNK.js';
import { runCommandGrid } from '../green-grid/world.js';
import type { SimWorldScenario } from '../types.js';

// The outside servers and clock are synthetic; lending, the ledger, carrying and captains are real.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-54897-PROOF',
  title: 'The conductor carries several distinct grid chunks at once without losing its boundaries',
  async run(ctx) {
    try {
      const edge = await boundary[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'boundaries') });
      assert.deepEqual(edge, { ok: true }, 'the existing single-chunk boundaries');
      const seen = await runCommandGrid(ctx.universeRoot, ctx.seed);
      const dir = join(ctx.universeRoot, `gg-sixty-${ctx.seed}`, 'state/loop-agents/fleet-conductor');
      const rows = chunkRows(readLedger({ dir }));
      // Both captains actually began during the intersection of their ledger reservations.
      const overlap = rows.some((a, i) => rows.slice(i + 1).some(b => {
        const start = Math.max(Date.parse(a.at), Date.parse(b.at));
        const end = Math.min(a.end ? Date.parse(a.end.at) : Infinity, b.end ? Date.parse(b.end.at) : Infinity);
        const beganA = seen.begun.find(x => x.batch === a.batch);
        const beganB = seen.begun.find(x => x.batch === b.batch);
        return !!beganA && !!beganB && Math.max(start, beganA.at, beganB.at) < end;
      }));
      assert.ok(overlap, 'two different chunks must be carried during overlapping reservations');
      for (const [i, a] of rows.entries()) for (const b of rows.slice(i + 1)) {
        const start = Math.max(Date.parse(a.at), Date.parse(b.at));
        const end = Math.min(a.end ? Date.parse(a.end.at) : Infinity, b.end ? Date.parse(b.end.at) : Infinity);
        if (start < end) assert.deepEqual(Object.keys(a.goals).filter(g => g in b.goals), [], 'concurrent chunks do not share goals');
      }
      assert.deepEqual(seen.broken, [], 'no lost work, false green or capacity violation');
      const completed = rows.flatMap(r => Object.keys(r.ended ?? {}));
      assert.equal(new Set(completed).size, completed.length, 'no cell completed twice');
      assert.equal(completed.length, seen.cells, 'all cells completed');
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'multi-chunk or boundary proof failed', diff: String(error) };
    }
  },
}];
