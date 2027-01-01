// CAPTAIN-SPREADS-GRIDS-3 — four bodies become one accepted result across two servers.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { runJob } from '../../../kit/grid/job.js';
import type { SimWorldScenario } from '../types.js';
import { jobOf, piece, world } from './captain-spreads-grids.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAPTAIN-COMBINES-FOUR-BODIES',
    title: 'Two servers and four bodies produce one accepted result under two seeds',
    async run(ctx) {
      const shared = 'src/shared-output.txt';
      const work = [
        piece(shared, `seed ${ctx.seed} first shared writer`),
        piece(shared, `seed ${ctx.seed} second shared writer`),
        piece(`src/independent-a-${ctx.seed}.txt`, `seed ${ctx.seed} independent A`),
        piece(`src/independent-b-${ctx.seed}.txt`, `seed ${ctx.seed} independent B`),
      ];
      const sharedStarts: { finished: number; base: string }[] = [];
      const fleet = world(join(ctx.universeRoot, `captain-combines-${ctx.seed}`), { serverA: 'local', serverB: 'spot' }, {
        act: async (body, state, goal) => {
          if (body.file === shared) sharedStarts.push({ finished: state.finished.filter(done => done.file === shared).length, base: goal.base });
          return true;
        },
      });
      const result = await runJob(jobOf(`combine-${ctx.seed}`, fleet.w.base, work, 2), fleet.p);
      const sharedHosts = fleet.w.bodies.filter(body => body.file === shared).map(body => body.host);
      const sharedResults = result.pieces.slice(0, 2);

      assert.deepEqual(
        [result.ok, result.check?.ok, result.captains, result.servers, result.whole, result.ended, result.doubled, result.noCause, result.pieces.length],
        [true, true, 2, 2, 4, 4, 0, 0, 4],
      );
      assert.equal(result.kind, 'union-job');
      assert.equal(fleet.w.checks, 1, 'one whole-job check');
      assert.equal(fleet.w.bodies.length, 4, 'four distinct body invocations');
      assert.equal(new Set(sharedHosts).size, 1);
      assert.equal(sharedHosts.length, 2);
      assert.equal(new Set(sharedResults.map(pieceResult => pieceResult.batch)).size, 1);
      assert.deepEqual(sharedStarts.map(start => start.finished), [0, 1]);
      assert.equal(sharedStarts[1]?.base, sharedResults[0]?.head);
      assert.ok(sharedResults[0]?.head);
      assert.ok(sharedResults[1]?.head);
      assert.notEqual(sharedResults[0]?.head, sharedResults[1]?.head);
      assert.deepEqual(result.pieces.map(pieceResult => pieceResult.result), ['taken', 'taken', 'taken', 'taken']);
      assert.deepEqual(result.pieces.map(pieceResult => pieceResult.envelope.length > 0), [true, true, true, true]);
      ctx.recorder.event('captain-combines-four-bodies', {
        acceptedJobResults: result.ok ? 1 : 0,
        bodies: fleet.w.bodies.length,
        servers: result.servers,
        sharedWriterHosts: sharedHosts,
        seed: ctx.seed,
      });
      await fleet.over();
      return { ok: true as const };
    },
  },
];
