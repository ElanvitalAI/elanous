// ELAN-ASK-RUN-E49849FA-AC23-4299-B132-83B549B2BD2C-4
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { runJob } from '../../../kit/grid/job.js';
import type { SimWorldScenario } from '../types.js';
import { jobOf, piece, world } from './captain-spreads-grids.js';
import { simWorldScenarios as placement } from './captain-spreads-grids-placement.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPTAIN-SPREADS-GRIDS-RESIZE',
  title: 'one bounded shape change follows repeated part failure without exceeding the job budget',
  async run(ctx) {
    const bad = 'src/bad.txt';
    const sim = world(join(ctx.universeRoot, 'resize'), { desk: 'local', spot: 'spot', paid: 'paid' }, {
      act: async body => body.file !== bad || body.batch.includes('-r'),
    });
    try {
      const work = [piece(bad, 'make src/bad.txt'), piece('src/b.txt', 'make b'), piece('src/c.txt', 'make c'), piece('src/d.txt', 'make d')];
      const events: unknown[] = [];
      const ask = jobOf('resize', sim.w.base, work, 2);
      const row = await runJob(ask, { ...sim.p, say: event => { events.push(event); sim.p.say?.(event); } });
      const attempts = sim.w.bodies.filter(body => body.file === bad);
      assert.deepEqual(attempts.map(body => body.batch.includes('-r')), [false, false, true]);
      assert.equal(events.length, 1);
      assert.deepEqual(events[0], { job: 'resize', shape: row.shape });
      assert.deepEqual([row.shape?.from, row.shape?.to], [2, 1]);
      assert.match(row.shape!.why, /make src\/bad\.txt/u);
      assert.deepEqual([row.ok, row.ended, row.whole, row.doubled], [true, 4, 4, 0]);
      assert.deepEqual(row.pieces.filter(p => p.envelope === envelopeId(work[0]!)).map(p => [p.result, p.batch]), [['taken', attempts[2]!.batch]]);
      // source: src/ux-sim/sim-world/fleet/captain-spreads-grids.ts (jobOf default)
      assert.ok(row.minutes <= 120, `job spent ${row.minutes} minutes`);
      const noRoom = await placement[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'no-room') });
      assert.deepEqual(noRoom, { ok: true });
      ctx.recorder.event('resize-proof', { shape: row.shape, minutes: row.minutes, attempts: attempts.length });
      return { ok: true as const };
    } catch (error) {
      return { ok: false as const, reason: 'resize or no-room proof failed', diff: String(error instanceof Error ? error.stack : error) };
    } finally {
      await sim.over();
    }
  },
}];
