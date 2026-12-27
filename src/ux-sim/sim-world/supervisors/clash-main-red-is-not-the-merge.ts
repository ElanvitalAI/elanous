import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { clashSolver } from './clash-line-takes-all.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const header = "import { expect, test } from 'bun:test';\nimport { limit } from './limit';\n";
const check = (name: string, max: number) => `test('${name}', () => expect(limit).toBeLessThan(${max}));\n`;
const limit = (n: number) => `export const limit = ${n};\n`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASH-MAIN-RED-IS-NOT-THE-MERGE', title: 'A red on main is not a red caused by the merge',
  async run(ctx) {
    const state = join(ctx.universeRoot, `main-red-${ctx.seed}`), worlds: GitWorld[] = [];
    const relay = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('', { status: 500 }) });
    const solve = clashSolver(state, relay.port!, worlds);
    type Told = { result?: { outcome: string; detail?: string }; receipt?: { verify?: { detail?: string } } };
    const file = 'src/limit.test.ts';
    try {
      mkdirSync(state, { recursive: true });
      const base = { 'src/limit.ts': limit(4), [file]: header + check('main red', 1) + check('merge red', 100) };
      const branch = { [file]: base[file].replace('LessThan(1)', 'LessThan(2)').replace('LessThan(100)', 'LessThan(10)') + '\n// branch\n' };
      const first = await solve(1, base, branch, { 'src/limit.ts': limit(5) }) as Told;
      assert.equal(first.result?.outcome, 'merged', JSON.stringify(first.result));
      assert.match(first.receipt?.verify?.detail ?? '', /red on main [a-f0-9]{40}: src\/limit\.test\.ts: main red/u);
      const greenBase = { ...base, [file]: header + check('merge red', 100) };
      const second = await solve(2, greenBase, { [file]: greenBase[file].replace('LessThan(100)', 'LessThan(10)') + '\n// branch\n' }, { 'src/limit.ts': limit(16) }) as Told;
      assert.notEqual(second.result?.outcome, 'merged', `second ${JSON.stringify(second)}`);
      assert.match(second.result?.detail ?? '', /merge red/u);
      const both = await solve(3, base, branch, { 'src/limit.ts': limit(16) }) as Told;
      assert.notEqual(both.result?.outcome, 'merged', `both ${JSON.stringify(both)}`);
      assert.match(both.result?.detail ?? '', /merge red/u);
      assert.doesNotMatch(both.result?.detail ?? '', /main red/u);
      const noAnswer = { ...base, [file]: header + "if (process.cwd().includes('main-tree')) process.exit(2);\n" + check('main red', 1) };
      const fourth = await solve(4, noAnswer, { [file]: noAnswer[file] + '\n// branch\n' }, { 'src/limit.ts': limit(5) }) as Told;
      assert.equal((fourth as Told & { outcome?: string }).outcome, 'not-measured', JSON.stringify(fourth));
      ctx.recorder.event('clash-main-red-is-not-the-merge', { mainRed: 1, mergeRed: 2, noAnswer: 1 });
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
    finally { relay.stop(true); for (const w of worlds) w.dispose(); }
  },
}];
