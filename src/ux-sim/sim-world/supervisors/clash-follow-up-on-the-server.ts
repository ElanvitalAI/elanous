import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { clashSolver } from './clash-line-takes-all.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const USE = "import { limit } from './limit';\nimport { pin } from './vault/secrets';\nexport const twice = (): number => limit * 2;\nexport namespace WithPin {\nexport const twice = (): number => limit * 2 * pin / pin;\n}\n";
const PLAIN_USE = "import { limit } from './limit';\nexport const twice = (): number => limit * 2;\n";
const TEST = "import { expect, test } from 'bun:test';\nimport { twice } from './use';\n\ntest('it doubles', () => {\n  expect(twice()).toBe(8);\n});\n\ntest('it waits', async () => {\n  await expect(Promise.resolve(twice())).resolves.toBe(8);\n});\n";
const SIMPLE_USE = "import { limit } from './limit';\nexport const twice = (): number => limit * 2;\n";
const SIMPLE_TEST = "import { expect, test } from 'bun:test';\nimport { twice } from './simple-use';\ntest('simple use doubles', () => { expect(twice()).toBe(8); });\n";
type Edit = { path: string; find: string; replace: string };
/** What the follow-up brain writes for each pull request of this scene. */
const EDITS: Record<number, Edit[]> = { // not-policy: fixture pull request numbers
  1: [{ path: 'src/use.ts', find: 'limit * 2;', replace: 'limit() * 2;' },
    { path: 'src/use.ts', find: 'limit * 2 * pin / pin', replace: 'limit() * 2 * pin / pin' },
    { path: 'src/simple-use.ts', find: 'limit * 2', replace: 'limit() * 2' }], // adapts all uses to main's change
  7: [{ path: 'src/use.ts', find: 'limit * 2', replace: 'limit() * 2' }],                       // the original consumer without the secret dependency
  2: [{ path: 'src/use.test.ts', find: 'expect(twice()).toBe(8)', replace: 'expect(twice()).toBe(NaN)' }],                      // asks less of the test
  3: [{ path: 'src/use.test.ts', find: "test('it doubles'", replace: "test.skip('it doubles'" }], // lets the test not run
  4: [{ path: 'src/use.test.ts', find: '  expect(twice()).toBe(8);\n', replace: '' }],           // takes the check out
  6: [{ path: 'src/use.test.ts', find: '  await expect(', replace: '  expect(' }],                // takes the await out: the test can no longer fail
  5: [{ path: 'src/use.ts', find: 'limit * 2', replace: 'limit * 3' }],                          // changes something, mends nothing
};

/** 12-26: 41 of 161 unsolved clashes of a day were merged well and red afterwards, and the check server never asked for the one follow-up edit. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASH-FOLLOW-UP-ON-THE-SERVER', title: 'A merge that is red after it was solved gets one small edit on the check server, and never one that asks less of a test',
  async run(ctx) {
    const state = join(ctx.universeRoot, `follow-up-${ctx.seed}`), worlds: GitWorld[] = [], fixes: number[] = []; let sawMain = 0, sawSecret = 0;
    const say = (backend: string, text: string) => new Response([{ admitted: { backend } }, { event: { type: 'text', delta: text } }, { done: true }].map(f => JSON.stringify(f)).join('\n') + '\n', { headers: { 'content-type': 'application/x-ndjson' } });
    const relay = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(req) { // not-policy: any free port
      const raw = await req.text(), { backend } = JSON.parse(raw) as { backend: string };
      if (/Two branches changed one file/u.test(raw)) return say(backend, 'KEPT');
      if (/You decide one thing/u.test(raw)) return say(backend, 'COVERS the merged line');
      const pr = /You repair one merge[\s\S]*?Pull request #(\d+)/u.exec(raw);
      if (pr) { fixes.push(Number(pr[1])); if (/What main changed[\s\S]*\+export const limit = \(\): number => 4;/u.test(raw)) sawMain++; if (/main-secret-line|vault\/secrets\.ts b\//u.test(raw)) sawSecret++; return say(backend, JSON.stringify({ edits: EDITS[Number(pr[1])] ?? [] })); }
      return say(backend, 'alpha author main fix beta\n'); // the clash in the story itself
    } });
    const solve = clashSolver(state, relay.port!, worlds);
    type Told = { result?: { outcome: string; cls?: string; detail?: string }; receipt?: { mainPatch: string; resolutions: { path: string; type: string }[] } };
    try {
      mkdirSync(state, { recursive: true });
      // one line of the story clashes (a brain solves it); main also made `limit` a function, which the branch's new code still reads as a number
      const base = { 'story.txt': 'alpha beta\n', 'src/limit.ts': 'export const limit = 4;\n', 'src/vault/secrets.ts': 'export const pin = 1;\n' };
      const own = { 'story.txt': 'alpha author beta\n', 'src/use.ts': USE, 'src/use.test.ts': TEST };
      // main also changed a file of secrets that the branch imports: its lines are never part of what the brain is shown
      const main = { 'story.txt': 'alpha main fix beta\n', 'src/limit.ts': 'export const limit = (): number => 4;\n', 'src/vault/secrets.ts': 'export const pin = 2; // main-secret-line\n' };
      const run = async (n: number) => await solve(n, base, n === 1 ? { ...own, 'src/simple-use.ts': SIMPLE_USE, 'src/simple-use.test.ts': SIMPLE_TEST } : own, main) as Told;

      const mended = await run(1);
      assert.equal(mended.result?.outcome, 'merged', JSON.stringify(mended.result));
      assert.match(mended.receipt!.mainPatch, /^\+export const twice = \(\): number => limit\(\) \* 2;$/mu, 'the edit is in what goes up');
      assert.match(mended.receipt!.mainPatch, /^\+export const twice = \(\): number => limit\(\) \* 2 \* pin \/ pin;$/mu, 'the edit is in what goes up');
      assert.match(mended.receipt!.mainPatch, /^\+ {2}expect\(twice\(\)\)\.toBe\(8\);$/mu, 'the test asks what it asked');
      assert.ok(mended.receipt!.resolutions.some(r => r.path === 'src/use.ts' && r.type === 'fixup'), JSON.stringify(mended.receipt!.resolutions));

      for (const n of [2, 3, 4, 6]) { // not-policy: the four ways of asking less
        const less = await run(n);
        assert.notEqual(less.result?.outcome, 'merged', `#${n}: a test that asks less is never pushed`);
        assert.match(less.result?.detail ?? '', /follow-up edit: src\/use\.test\.ts: a follow-up edit may not change what a test expects, its name, or whether it runs/u, `#${n}: ${JSON.stringify(less.result)}`);
        assert.match(less.result?.detail ?? '', /it doubles/u, 'the repair still hears which test is red');
      }

      const useless = await run(5);
      assert.notEqual(useless.result?.outcome, 'merged', 'an edit that leaves the test red is never pushed');
      assert.match(useless.result?.detail ?? '', /not green on the solved head/u, JSON.stringify(useless.result));
      assert.deepEqual(fixes, [1, 2, 3, 4, 6, 5], 'one follow-up edit is asked for each red merge, never a second');
      assert.equal(sawSecret, 0, 'what main changed in a file of secrets is never shown, though the branch imports it');
      assert.equal(sawMain, fixes.length, 'the brain is shown what main changed in the file the branch imports');
      {
        const mended = await solve(7, base, { ...own, 'src/use.ts': PLAIN_USE }, main) as Told;
        assert.equal(mended.result?.outcome, 'merged', JSON.stringify(mended.result));
        assert.match(mended.receipt!.mainPatch, /^\+export const twice = \(\): number => limit\(\) \* 2;$/mu, 'the edit is in what goes up');
        assert.ok(mended.receipt!.resolutions.some(r => r.path === 'src/use.ts' && r.type === 'fixup'), JSON.stringify(mended.receipt!.resolutions));
      }
      ctx.recorder.event('clash-follow-up-on-the-server', { pushed: 1, refused: 4, stillRed: 1 }); // not-policy: the fixtures above
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
    finally { relay.stop(true); for (const w of worlds) w.dispose(); }
  },
}];
