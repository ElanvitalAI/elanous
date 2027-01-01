import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { conditionRest } from '../../../kit/fleet-conductor/harvest-outcomes.js';
import type { GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-C1FB874FFE82DBCA1FC9-REST-REMAINING',
  title: 'Loop launches leave an empty host alone and duplicate answers are not proof',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'home');
    const cwd = join(ctx.universeRoot, 'cwd');
    const entry = join(ctx.universeRoot, 'observe.cjs');
    mkdirSync(home, { recursive: true });
    mkdirSync(cwd, { recursive: true });
    writeFileSync(entry, 'console.log(JSON.stringify({cwd: process.cwd(), tmp: process.env.TMPDIR, work: process.env.ELANOUS_WORK_ROOT ?? null}));\n');
    const oldHome = process.env.HOME;
    process.env.HOME = home;
    try {
      for (const track of ['land-graph', 'JUDGE-BUTLER']) {
        for (let attempt = 0; attempt < 2; attempt++) {
          const child = spawnElanousSync([], {
            stateDir: join(ctx.universeRoot, 'state'), bin: entry, cwd,
            env: { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: '/tmp/wbn-parent-tmp', ELANOUS_TRACK: track, NODE_ENV: 'test' },
            encoding: 'utf8',
          });
          assert.equal(child.error, undefined);
          assert.equal(child.status, 0);
          assert.deepEqual(JSON.parse(String(child.stdout)), { cwd, tmp: '/tmp/wbn-parent-tmp', work: null });
          assert.deepEqual(readdirSync(home), []);
          assert.deepEqual(readdirSync(cwd), []);
        }
      }
    } finally {
      if (oldHome === undefined) delete process.env.HOME;
      else process.env.HOME = oldHome;
    }
    const goal = { contract: { core: [{ id: 'C1', claim: 'loop launch preserves cwd and TMPDIR' }] } } as Pick<GoalRow, 'contract'>;
    assert.equal(conditionRest(goal, 'DONE_CONDITION C1 proven observed'), null);
    assert.equal(conditionRest(goal, 'DONE_CONDITION C1 proven observed\nDONE_CONDITION C1 proven observed'),
      'REST: REMAINING — C1: loop launch preserves cwd and TMPDIR (not-measured: duplicate answers)');
    assert.equal(conditionRest(goal, 'DONE_CONDITION C2 proven observed'),
      'REST: REMAINING — C1: loop launch preserves cwd and TMPDIR (not-measured: no valid answer)');
    ctx.recorder.event('workspace-by-need-remaining', { launches: 4, duplicateAnswers: 'not-measured' });
    return { ok: true };
  },
}];
