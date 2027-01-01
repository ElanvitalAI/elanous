// Real placement, child checkout, harvest and HQ shipping; only the brain and PR service are synthetic.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { world } from '../fleet/repair-goals-go-to-subagents.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-60460-PROOF',
  title: 'Held repair reseats without deleting its failure record',
  async run(ctx) {
    const previous = getTestStateRoot(), root = ctx.universeRoot, branch = 'fleet/part-42';
    const hold = JSON.stringify({ 42: { by: 'OP', reason: 'DIRECTOR reads this first', at: '2026-12-25T00:00:00Z' } });
    const setup = async (name: string, file?: string) => {
      setTestStateRoot(join(root, name, 'test-state'));
      const w = await world(join(root, name), { 42: { branch, file } });
      mkdirSync(join(w.state, 'land-graph'), { recursive: true });
      writeFileSync(join(w.state, 'land-graph/holds.json'), hold);
      return w;
    };
    try {
      // U1: a competing push makes the first repair fail to ship, leaving a real failure record.
      const w = await setup('moved'), [first] = w.placed();
      assert.equal(first?.kind, 'subagent');
      await w.body(first, 'echo repaired >> src/part.py', () => w.push(branch, 'src/shared.py', 'somebody else\n'));
      const theirs = w.tip(branch);
      await w.harvest();
      const inbox = join(w.state, 'failure-inbox.jsonl'), failure = readFileSync(inbox, 'utf8');
      assert.notEqual(failure, '');
      assert.deepEqual([w.tip(branch) === theirs, w.row().status], [true, 'verified']);
      // C1: keep the inbox untouched; the real placement door must retry and preserve both changes.
      let again = w.placed()[0];
      for (let tries = 0; !again && tries < 6; tries++) again = w.placed()[0];
      assert.equal(again?.kind, 'subagent', w.log().slice(-1500));
      await w.body(again, 'echo repaired >> src/part.py');
      await w.harvest();
      assert.deepEqual([w.show(branch, 'src/shared.py'), w.show(branch, 'src/part.py')], ['somebody else\n', 'change of 42\nrepaired\n']);
      assert.ok(readFileSync(inbox, 'utf8').includes(failure));
      assert.equal(readFileSync(join(w.state, 'land-graph/holds.json'), 'utf8'), hold);
      // E1: an ordinary unmoved repair still ships; guarded authentication work remains unplaced.
      const ordinary = await setup('ordinary'), [placed] = ordinary.placed();
      assert.equal(placed?.kind, 'subagent');
      await ordinary.body(placed, 'echo repaired >> src/part.py');
      await ordinary.harvest();
      assert.equal(ordinary.show(branch, 'src/part.py'), 'change of 42\nrepaired\n');
      const guarded = await setup('guarded', 'src/auth/session.py');
      assert.equal(guarded.placed().filter(x => x.kind === 'subagent').length, 0);
      assert.equal(guarded.sent(), false);
      ctx.recorder.event('repair-reseated', { retry: 'subagent', bothChanges: true, inboxRetained: true });
      return { ok: true };
    } finally { setTestStateRoot(previous ?? null); }
  },
}];
