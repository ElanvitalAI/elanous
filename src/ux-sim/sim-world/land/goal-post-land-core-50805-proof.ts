// Regression through the live subagent door, with an isolated state directory.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { liveElanImplementWorld } from '../../../kit/elan-implement/live.js';
import type { Lease } from '../../../kit/elan-implement/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-50805-PROOF',
  title: 'No-brain PR leases reject instead of claiming work',
  async run(ctx) {
    try {
      const door = (await liveElanImplementWorld(ctx.universeRoot, 'DSP')).doors.subagent;
      const task = { cell: 'POST-LAND-CORE-50805', pr: 50805, version: '0.4.27', brief: 'Repair the PR', branch: 'fixture', head: 'a'.repeat(40) };
      assert.deepEqual(await Promise.all([door.start(task), door.start(task)]), [
        { refused: 'no eligible mission brain' }, { refused: 'no eligible mission brain' },
      ]);
      assert.deepEqual(await door.start(task), { refused: 'no eligible mission brain' });
      assert.deepEqual(await door.start({ ...task, pr: null }), { refused: 'no eligible mission brain' });
      assert.deepEqual(await door.start({ ...task, brain: 'unknown' }), { refused: 'no eligible mission brain' });
      const dir = join(ctx.universeRoot, 'legacy-worktree');
      mkdirSync(dir, { recursive: true });
      const observed = await door.observe({ run: `worktree:${dir}` } as Lease);
      assert.equal(observed.state, 'gone');
      assert.equal(observed.note, 'PR branch worktree has no worker');
      ctx.recorder.event('no-brain-rejected', { pr: 50805, legacy: observed.state });
      return { ok: true };
    } catch (e) {
      return simWorldFailure('no-brain PR door', String(e));
    }
  },
}];
