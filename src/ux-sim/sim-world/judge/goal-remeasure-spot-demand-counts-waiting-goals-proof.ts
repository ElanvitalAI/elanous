// Re-measure the signed waiting-demand cell through the conductor's refill entrance.
// Only the host and brain ports are simulated; the ledger and placement are the product's.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeRefill } from '../../../kit/fleet-conductor/refill.js';
import { goal, world } from '../fleet/fleet-place-in-two-minutes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REMEASURE-SPOT-DEMAND-COUNTS-WAITING-GOALS-PROOF',
  title: 'Waiting goals are counted through the real refill entrance',
  async run(ctx) {
    const rows = [
      { name: 'one-seat-three-goals', hosts: ['h1'], count: 3, want: 2 },
      // The original incident had 79 waiting goals; the one free seat serves one next pass.
      { name: 'one-seat-seventy-nine-goals', hosts: ['h1'], count: 79, want: 78 },
      { name: 'two-seats-four-goals', hosts: ['h1', 'h2'], count: 4, want: 2 },
      { name: 'one-seat-one-goal', hosts: ['h1'], count: 1, want: 0 },
    ];
    for (const row of rows) {
      const w = world(ctx.universeRoot, row.name, {
        hosts: row.hosts, goals: Array.from({ length: row.count }, (_, i) => goal(`G-${i + 1}`, 'verified')), batches: [],
      });
      const d = w.d('measure');
      await nodeRefill({ ...d, policy: { ...d.policy, refill: { ...d.policy.refill, placeBudgetSec: -1 } } });
      const observed = JSON.parse(readFileSync(join(w.dir, 'place-stuck.json'), 'utf8')) as { placeable: number; ids: string[] };
      ctx.recorder.event('waiting-goals', { row: row.name, observed });
      if (observed.placeable !== row.want || observed.ids.length !== 0) {
        return simWorldFailure(`${row.name}: expected placeable ${row.want} and no stuck goals, got ${JSON.stringify(observed)}`);
      }
    }
    return { ok: true };
  },
}];
