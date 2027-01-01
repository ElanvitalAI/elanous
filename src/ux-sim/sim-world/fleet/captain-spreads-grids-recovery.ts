// ELAN-ASK-RUN-E49849FA-AC23-4299-B132-83B549B2BD2C-2
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { runJob } from '../../../kit/grid/job.js';
import type { SimWorldScenario } from '../types.js';
import { jobOf, piece, simWorldScenarios as recoveryScenes, world } from './captain-spreads-grids.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPTAIN-SPREADS-GRIDS-RECOVERY',
  title: 'a disappearing server preserves finished parts and the accepted result',
  async run(ctx) {
    try {
      // The existing scene drives real jobs through a server cut and asserts the
      // finished piece is not rerun and the accepted result equals the baseline.
      const recovery = await recoveryScenes[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'recovery') });
      assert.deepEqual(recovery, { ok: true });
      const shared = world(join(ctx.universeRoot, 'ordered'), { desk: 'local', spot: 'spot' });
      try {
        const work = [piece('src/same.txt', 'first'), piece('src/other.txt', 'other'), piece('src/same.txt', 'second')];
        const result = await runJob(jobOf('ordered', shared.w.base, work, 2), shared.p);
        assert.equal(result.ok, true);
        assert.equal(shared.w.bodies.filter(body => body.file === 'src/same.txt').length, 1);
        assert.equal(new Set(shared.w.bodies.filter(body => body.file === 'src/same.txt').map(body => body.host)).size, 1);
        const contents = execFileSync('git', ['show', `${result.head}:src/same.txt`], { cwd: shared.w.repo('hq'), encoding: 'utf8' });
        assert.equal(contents, 'first\nsecond\n');
      } finally {
        await shared.over();
      }
      ctx.recorder.event('recovery-and-ordered-writers', { recovery: 'passed', ordered: 'first then second' });
      return { ok: true as const };
    } catch (error) {
      return { ok: false as const, reason: 'recovery or ordered writers failed', diff: String(error instanceof Error ? error.stack : error) };
    }
  },
}];
