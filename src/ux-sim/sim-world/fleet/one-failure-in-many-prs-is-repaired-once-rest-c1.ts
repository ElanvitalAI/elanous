// Three independently changed PRs expose the same current-head failure at the real placement door.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { liveGoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { nodePlace, readLedger, saveLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldScenarios as earlierReceipt } from './red-receipt-name-retry.js';
import { git, world } from './repair-goals-go-to-subagents.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-FAILURE-IN-MANY-PRS-IS-REPAIRED-ONCE-REST-C1',
  title: 'Three unrelated pull requests wait for one shared failure repair',
  async run(ctx) {
    const previous = getTestStateRoot();
    setTestStateRoot(join(ctx.universeRoot, 'test-state'));
    try {
      const w = await world(join(ctx.universeRoot, 'three'), {
        41: { branch: 'fleet/forty-one', file: 'src/one.py' },
        42: { branch: 'fleet/forty-two', file: 'src/two.py' },
        43: { branch: 'fleet/forty-three', file: 'src/three.py' },
      });
      const origin = join(ctx.universeRoot, 'three/origin.git');
      assert.deepEqual(['fleet/forty-one', 'fleet/forty-two', 'fleet/forty-three'].map(branch => git(origin, ['diff', '--name-only', 'main', branch]).trim()), ['src/one.py', 'src/two.py', 'src/three.py'], 'the three PRs change distinct files');
      const ids = ['LAND-REPAIR-41', 'LAND-REPAIR-42', 'LAND-REPAIR-43'];
      const heads = [w.tip('fleet/forty-one'), w.tip('fleet/forty-two'), w.tip('fleet/forty-three')];
      const d = w.deps();
      const state = join(ctx.universeRoot, 'receipts-state'), seat = join(ctx.universeRoot, 'receipts-seat');
      mkdirSync(join(state, 'loop-agents/fleet-conductor'), { recursive: true });
      writeFileSync(join(state, 'loop-agents/fleet-conductor/open-heads.json'), JSON.stringify(Object.fromEntries([41, 42, 43].map((pr, i) => [pr, { head: heads[i], at: 1 }]))));
      for (const [i, pr] of [41, 42, 43].entries()) {
        const dir = join(seat, 'RES/evidence/PREGATE-RED', `${pr}-${heads[i]!.slice(0, 12)}-server`);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr, head: heads[i], status: 'RED', failure: 'FOCUSED_NEW_FAILURE', steps: [{ name: 'focused', exit: 1 }] }));
        writeFileSync(join(dir, 'focused.raw'), '(fail) src/shared.test.ts > rejects empty input [1.00ms]\n');
      }
      const redHeads = liveGoalFactPorts(state, seat).redHeads!;
      nodePlace({ ...d, ports: { ...d.ports, redHeads } });
      const observed = w.log().split('\n').filter(Boolean).map(line => JSON.parse(line)).find(row => row.kind === 'shared-red-names');
      assert.deepEqual(Object.values(observed?.changed ?? {}), ['41,42,43'], 'the real placement groups three current-head failures');
      const rows = Object.values(readLedger(d).goals);
      const shared = rows.filter(g => !ids.includes(g.id) && JSON.stringify(g).includes('src/shared.test.ts > rejects empty input'));
      assert.equal(shared.length, 1, 'one shared repair goal for the named failure');
      assert.deepEqual(w.launches.flatMap(x => x.goals.map(g => g.id)).filter(id => ids.includes(id)), [], 'all three PR repairs wait for the shared repair');
      for (const id of ids) assert.deepEqual(readLedger(d).goals[id]?.sharedRepairDeps, [shared[0]!.id], `${id} waits for this shared goal`);
      assert.deepEqual({ goals: shared.map(g => g.title), waits: ids.map(id => readLedger(d).goals[id]?.sharedRepairDeps?.includes(shared[0]!.id)), launched: w.launches.flatMap(x => x.goals.map(g => g.id)).filter(id => ids.includes(id)) }, { goals: ['Repair shared failure: src/shared.test.ts > rejects empty input'], waits: [true, true, true], launched: [] }, 'one named shared goal holds all three PR repairs');
      nodePlace({ ...d, ports: { ...d.ports, redHeads } });
      assert.equal(Object.values(readLedger(d).goals).filter(g => !ids.includes(g.id) && JSON.stringify(g).includes('src/shared.test.ts > rejects empty input')).length, 1, 'a repeated placement creates no second shared goal');
      assert.deepEqual(w.launches.flatMap(x => x.goals.map(g => g.id)).filter(id => ids.includes(id)), [], 'the PR repairs still wait on the next pass');
      const completed = readLedger(d);
      completed.goals[shared[0]!.id]!.status = 'done';
      saveLedger(d, completed);
      nodePlace({ ...d, ports: { ...d.ports, redHeads } });
      assert.ok(w.launches.flatMap(x => x.goals.map(g => g.id)).some(id => ids.includes(id)), 'the PR repairs can proceed after the shared goal completes');
      assert.deepEqual(await earlierReceipt[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'earlier') }), { ok: true }, 'the earlier red-receipt retry stays intact');
      ctx.recorder.event('shared-failure', { shared: shared.length, waiting: 3 });
      return { ok: true };
    } finally { setTestStateRoot(previous ?? null); }
  },
}];
