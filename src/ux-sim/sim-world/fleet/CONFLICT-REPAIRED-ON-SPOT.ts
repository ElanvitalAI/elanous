// CONFLICT-REPAIRED-ON-SPOT — a pull request of the fleet that conflicts with main is repaired by a light body on a host without a login. HQ merges
// main into the head with the conflicts marked, the body resolves them, and HQ pushes only when no marker and no test line of either side is lost.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { lostOfMain } from '../../../kit/fleet-conductor/light-repair.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { git, world } from './repair-goals-go-to-subagents.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'CONFLICT-REPAIRED-ON-SPOT', TEST = 'src/both.test.ts';
const ours = "test('ours', () => { expect(a).toBe(1); });\n", theirs = "test('theirs', () => { expect(b).toBe(2); });\n";

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'A conflict with main is resolved on a host without a login, and nothing of either side is lost',
  async run(ctx) {
    const previous = getTestStateRoot(), at = (name: string) => join(ctx.universeRoot, name); setTestStateRoot(at('test-state'));
    try {
      // C1 the ordinary way: one light body, told the file, and the branch grows by a merge that has both sides.
      const w = await world(at('whole'), { 7: { branch: 'fleet/seven', file: 'src/shared.py', main: 'main went another way\n' } }), was = w.tip('fleet/seven'), [x] = w.placed();
      assert.equal(x?.kind, 'subagent', w.log().slice(-1500));
      assert.match(x!.goals[0]!.goal, /these files conflict: src\/shared\.py\./u);
      const end = await w.body(x, "grep -q '^<<<<<<<' src/shared.py && printf 'change of 7\\nmain went another way\\n' > src/shared.py"); await w.harvest();
      ctx.recorder.event('repaired', { end: end.state, tip: w.tip('fleet/seven'), was });
      assert.deepEqual([w.show('fleet/seven', 'src/shared.py'), w.grew(was, 'fleet/seven')], ['change of 7\nmain went another way\n', true], `${end.summary}\n${w.log().slice(-1500)}`);
      execFileSync('git', ['-C', at('whole/origin.git'), 'merge-tree', '--write-tree', 'main', 'fleet/seven'], { stdio: 'ignore' });   // throws on a conflict

      // E1 what HQ does not push: a marker left behind, a test of main dropped, a test of the pull request dropped. A resolved test goes out.
      const ways: [string, string, boolean][] = [['marker', `${ours}<<<<<<< x\n${theirs}`, false], ['lost-main', ours, false], ['lost-ours', `${theirs}more\n`, false], ['both', ours + theirs, true]];
      for (const [name, text, goes] of ways) {
        const v = await world(at(name), { 7: { branch: 'fleet/seven', file: TEST, text: ours, main: theirs } }), before = v.tip('fleet/seven'), [y] = v.placed();
        v.answer(y!, dir => { writeFileSync(join(dir, TEST), text); git(dir, ['commit', '-qam', 'resolved']); }); await v.harvest();
        assert.deepEqual([y?.kind, v.tip('fleet/seven') !== before, v.row().isolationLevel === 'L3'], ['subagent', goes, !goes], `${name}: ${JSON.stringify(v.row())}`);
      }

      // A repair without a conflict that merges main by itself: main had changed a test since the branch left it, and that is no loss of the repair
      // (12-24 #51075: green work refused for a line that main had replaced).
      const m = await world(at('merges'), { 7: { branch: 'fleet/seven' }, 8: { branch: 'fleet/eight', file: TEST, main: theirs } }), old = m.tip('fleet/seven'), one = m.placed().find(z => z.goals[0]!.id === 'LAND-REPAIR-7');
      m.answer(one!, dir => { git(dir, ['merge', '-q', '--no-edit', 'origin/main']); writeFileSync(join(dir, 'src/part.py'), 'repaired\n'); git(dir, ['commit', '-qam', 'repair']); }); await m.harvest();
      assert.deepEqual([m.show('fleet/seven', TEST), m.grew(old, 'fleet/seven')], [theirs, true], m.log().slice(-1500));

      // E2 main moved into the conflict after the host read it: nothing is sent, and the goal waits for a newer main there. No heavier
      // body takes it meanwhile, although this host has a login. With the newer main a light body takes it; a wait of an hour ends.
      const o = await world(at('old'), { 7: { branch: 'fleet/seven' } }); o.push('main', 'src/part.py', 'a later main\n');
      const waits = () => [o.placed().map(z => z.kind), o.sent(), o.row().isolationLevel, /older than the conflict/.test(o.log())];
      assert.deepEqual([waits(), waits()], [[[], false, undefined, true], [[], false, undefined, true]], o.log().slice(-1500));
      const book = join(o.state, 'loop-agents/fleet-conductor/ledger.json'), kept = readFileSync(book, 'utf8'), since = JSON.parse(kept);
      assert.equal(typeof since.goals['LAND-REPAIR-7'].oldMainAt, 'string'); since.goals['LAND-REPAIR-7'].oldMainAt = '2026-12-22T00:00:00.000Z'; writeFileSync(book, JSON.stringify(since));
      assert.deepEqual(o.placed().map(z => z.kind), ['child-harness'], 'a wait without an end');
      writeFileSync(book, kept); git(at('old/host'), ['fetch', '-q', 'origin']);
      assert.deepEqual([o.placed().map(z => z.kind), o.row().oldMainAt], [['subagent'], undefined], o.log().slice(-1500));
      // E3 a conflict in a security file stays with the heavier body.
      const s = await world(at('kept'), { 7: { branch: 'fleet/seven', file: 'src/auth/session.py', main: 'other\n' } });
      assert.deepEqual([s.placed().some(z => z.kind === 'subagent'), s.row().isolationLevel], [false, 'L3']);
      // The same for a file that main deleted while the pull request changed it: no marker says so, and a light body does not decide it.
      const g = await world(at('gone'), { 7: { branch: 'fleet/seven', file: 'src/shared.py', gone: true } });
      assert.deepEqual([g.placed().some(z => z.kind === 'subagent'), g.sent(), g.row().isolationLevel, /one side deleted src\/shared\.py/.test(g.log())], [false, false, 'L3', true], g.log().slice(-1500));
      // E4 a line of main that the pull request itself had taken away is no loss; one that it kept is.
      const lost = (from: string) => lostOfMain(rev => ({ base: theirs, main: theirs + ours, head: ours, from })[rev] ?? null, { main: 'main', head: 'head', from: 'from', base: 'base' }, [TEST, 'src/part.ts'])?.split(':')[0] ?? null;
      assert.deepEqual([lost(''), lost(theirs)], [null, 'what a test of main asks']);
      return { ok: true };
    } finally { setTestStateRoot(previous ?? null); }
  },
}];
