import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { goneComment } from '../../../land-graph/smart-merge/main-in-tests.js';
import { clashSolver } from './clash-line-takes-all.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HEAD = "import { expect, test } from 'bun:test';\n";
/** `room` = the line of preparation both sides rewrite; `checks` = the tests under it. */
const file = (room: string, ...checks: string[]) => `${HEAD}const room = ${room};\n// one\n// two\n// three\n${checks.join('\n')}\n`;
const FITS = "test('it fits', () => {\n  expect(room).toBeGreaterThan(0);\n});";
const MINE = "test('mine fits too', () => {\n  expect(room).toBeLessThan(100);\n});";

/** The brains can keep only one of two versions of one line. In a test main's may stand, under four conditions; in the product it may not. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASH-TESTS-TAKE-MAIN', title: 'A line of preparation both sides rewrote in a test takes main\'s version, and no test or check of the branch goes',
  async run(ctx) {
    const state = join(ctx.universeRoot, `tests-${ctx.seed}`), worlds: GitWorld[] = [];
    const relay = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => // not-policy: any free port
      new Response([{ admitted: {} }, { event: { type: 'text', delta: 'const lost = true;\n' } }, { done: true }].map(f => JSON.stringify(f)).join('\n') + '\n', { headers: { 'content-type': 'application/x-ndjson' } }) });
    const solve = clashSolver(state, relay.port!, worlds);
    try {
      mkdirSync(state, { recursive: true });
      const t = 'src/room.test.ts';
      const taken = await solve(1, { [t]: file('4', FITS) }, { [t]: file('8 // roomy', FITS, MINE) }, { [t]: file('16', FITS) });
      assert.equal(taken.result?.outcome, 'merged', JSON.stringify(taken.result));
      const row = taken.receipt!.resolutions.find(r => r.path === t) as { path: string; type: string; gone?: string[] } | undefined;
      assert.deepEqual([row?.type, row?.gone], ['main-line-in-test', ['const room = 8 // roomy;']], 'the line that went is carried');
      assert.match(taken.receipt!.mainPatch, /^\+test\('mine fits too'/mu, 'the test the branch adds stays');
      assert.doesNotMatch(taken.receipt!.mainPatch, /^[+-]const room/mu);
      assert.match(goneComment([row!], 'f'.repeat(40)), /src\/room\.test\.ts`\n {2}- `const room = 8/u); // not-policy: fixture commit

      const red = await solve(2, { [t]: file('4', FITS) }, { [t]: file('8', FITS, MINE) }, { [t]: file('160', FITS) }); // not-policy: fixture PR number
      assert.notEqual(red.result?.outcome, 'merged', 'the branch\'s test is red with main\'s line');
      assert.match(red.result?.detail ?? '', /not green on the solved head/u);

      // the same red test on main itself is main's: the branch is not kept out for it
      const old = "test('main is red here', () => {\n  expect(1).toBe(2);\n});";
      const mains = await solve(5, { [t]: file('4', FITS, old) }, { [t]: file('8', FITS, old, MINE) }, { [t]: file('16', FITS, old) }); // not-policy: fixture PR number
      assert.equal(mains.result?.outcome, 'merged', JSON.stringify(mains.result));

      const check = (n: string) => `test('it fits', () => {\n  expect(room).toBe(${n});\n});`;
      const reader = await solve(3, { [t]: file('4', check('4')) }, { [t]: file('4', check('4 /* mine */')) }, { [t]: file('4', check('4 /* main */')) }); // not-policy: fixture PR number
      assert.notEqual(reader.result?.outcome, 'merged');
      assert.match(reader.result?.detail ?? '', /needs a reader, a check of the branch would go/u);

      const product = await solve(4, { 'src/room.ts': 'export const room = 4;\n' }, { 'src/room.ts': 'export const room = 8;\n' }, { 'src/room.ts': 'export const room = 16;\n' }); // not-policy: fixture PR number
      assert.notEqual(product.result?.outcome, 'merged', 'the product is never settled this way');
      ctx.recorder.event('clash-tests-take-main', { taken: 2, refused: 3 }); // not-policy: the fixtures above
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
    finally { relay.stop(true); for (const w of worlds) w.dispose(); }
  },
}];
