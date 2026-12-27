import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { clashSolver } from './clash-line-takes-all.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HEAD = "import { expect, test } from 'bun:test';\nimport { limit } from './limit';\n";
const test = (name: string, max: number) => `test('${name}', () => {\n  expect(limit).toBeLessThan(${max});\n});\n`;
const limit = (n: number) => `export const limit = ${n};\n`;

/** 12-26: #53933 and #53318 merged without a brain, their own scenes were red on the merged tree, and both were pushed. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASH-OWN-TESTS-WHOEVER-SOLVED', title: 'A merge no brain worked on runs the branch\'s own tests too, and a red one goes to repair instead of up',
  async run(ctx) {
    const state = join(ctx.universeRoot, `own-tests-${ctx.seed}`), worlds: GitWorld[] = []; let asked = 0;
    const relay = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => { asked++; return new Response('', { status: 500 }); } }); // not-policy: any free port, and a refusal nobody should hear
    const solve = clashSolver(state, relay.port!, worlds);
    type Told = { result?: { outcome: string; cls?: string; detail?: string }; receipt?: { verify?: { detail?: string } } };
    try {
      mkdirSync(state, { recursive: true });
      // no line clashes, so the device merges alone; but main moved the limit that the branch's new test reads
      const branch = (t: string) => ({ 'src/limit.test.ts': HEAD + t });
      const base = { 'src/limit.ts': limit(4) }, main = (n: number) => ({ 'src/limit.ts': limit(n) });
      const red = await solve(1, base, branch(test('it stays small', 100)), main(160)) as Told; // not-policy: fixture limits
      assert.notEqual(red.result?.outcome, 'merged', 'a red test of the branch is never pushed');
      assert.equal(red.result?.cls, 'branch-tests-red', JSON.stringify(red.result));
      assert.match(red.result?.detail ?? '', /not green on the solved head.*it stays small/su, 'the repair hears which test');

      const green = await solve(2, base, branch(test('it stays small', 100)), main(16)) as Told; // not-policy: fixture limits
      assert.equal(green.result?.outcome, 'merged', JSON.stringify(green.result));
      assert.match(green.receipt?.verify?.detail ?? '', /1 test file/u, 'the receipt says what ran');

      // red on main itself for the same reason: said, and no reason to stop
      const old = { ...base, 'src/limit.test.ts': HEAD + test('main is red here', 1) };
      const mains = await solve(3, old, branch(test('main is red here', 1) + test('it stays small', 100)), main(16)) as Told; // not-policy: fixture limits
      assert.equal(mains.result?.outcome, 'merged', JSON.stringify(mains.result));
      assert.match(mains.receipt?.verify?.detail ?? '', /red on main [a-f0-9]{40}: src\/limit\.test\.ts: main is red here/u);

      // the same named test is red on main even if its failure text changes
      const word = (n: number, side: string) => ({ 'src/limit.ts': `${limit(n)}export const side = '${side}';\n` }), reads = (first: string) => ({ 'src/limit.test.ts': `import { expect, test } from 'bun:test';\nimport { side } from './limit';\ntest('one name', () => {\n  ${first}\n  expect(side).toBe('nobody');\n});\n` });
      const other = await solve(4, { ...word(4, 'main'), ...reads('') }, reads("expect(side).toBe('mine');"), word(16, 'main')) as Told; // not-policy: fixture limits
      assert.equal(other.result?.outcome, 'merged', JSON.stringify(other.result));

      // more scenes than one solve may run: as many as may run are, a red one among them stops the merge, and the receipt says how many were left
      const many = Array.from({ length: 13 }, (_, i) => `S-${i}`), at = 'src/ux-sim/sim-world/ops/many.ts'; // not-policy: one more than SCENES_MAX
      const far = (a: number, b: number) => `export const a = ${a};\n${'// between\n'.repeat(9)}export const b = ${b};\n`; // not-policy: far enough apart to merge alone
      const pack = { [at]: far(1, 1), 'src/ux-sim/worlds/packs/ops/many.yaml': `schema: 1\nworld: ops\nscenarios:\n${many.map(id => `  - id: ${id}\n    module: ${at}\n`).join('')}`,
        'bin/elanous.mjs': `import { readFileSync } from 'node:fs';\nconst id = process.argv.at(-1).split('/')[1], red = id === 'S-3' && readFileSync('${at}', 'utf8').includes('a = 3');\nconsole.log(red ? 'FAIL S-3 seed 1 · a is 3' : 'PASS ' + id); process.exit(red ? 1 : 0);\n` };
      const most = await solve(5, pack, { [at]: far(2, 1) }, { [at]: far(1, 2) }) as Told; // not-policy: fixture numbers
      assert.equal(most.result?.outcome, 'merged', JSON.stringify(most.result));
      assert.match(most.receipt?.verify?.detail ?? '', /12 of 13 scene/u);
      const bad = await solve(6, pack, { [at]: far(3, 1) }, { [at]: far(1, 2) }) as Told; // not-policy: fixture numbers
      assert.equal(bad.result?.cls, 'branch-tests-red', JSON.stringify(bad.result));
      assert.equal(asked, 0, 'no brain was asked for any of them');
      ctx.recorder.event('clash-own-tests-whoever-solved', { pushed: 3, toRepair: 3 }); // not-policy: the fixtures above
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
    finally { relay.stop(true); for (const w of worlds) w.dispose(); }
  },
}];
