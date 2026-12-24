import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeRefill } from '../../../kit/fleet-conductor/refill.js';
import { goal, world } from '../fleet/fleet-place-in-two-minutes.js';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-DEMAND-COUNTS-WAITING-GOALS',
  title: 'Goals left behind when a placement pass runs out of time are still counted as server demand',
  async run(ctx) {
    // Enter through refill, with only host/brain ports faked. Expected counts are independent literals.
    for (const row of [
      { name: 'one-seat-three-goals', hosts: ['h1'], count: 3, want: 2 },
      { name: 'two-seats-four-goals', hosts: ['h1', 'h2'], count: 4, want: 2 },
      { name: 'one-seat-one-goal', hosts: ['h1'], count: 1, want: 0 },
    ]) {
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
    const result = await runSimWorldPackInProcess({
      world: 'fleet',
      seed: ctx.seed,
      engine: ctx.engine,
      only: 'FLEET-PLACE-IN-TWO-MINUTES',
      runDir: join(ctx.universeRoot, 'fleet-run'),
      packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'),
      expectBaseFile: null,
    });
    const observed = result.rows.map(row => [row.scenario, row.actual, row.verdict]);
    ctx.recorder.event('fleet.place.in.two.minutes', { engine: ctx.engine, observed });
    if (JSON.stringify(observed) !== JSON.stringify([['FLEET-PLACE-IN-TWO-MINUTES', 'pass', 'pass']])) {
      return simWorldFailure(`fleet/FLEET-PLACE-IN-TWO-MINUTES did not pass: ${JSON.stringify(observed)}`);
    }
    return { ok: true };
  },
}];
