// POST-LAND-CORE-58928: exercise the repository's normal test entrance, not a second parser.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const target = 'src/kit/elan-organ/guardian-levers.sim.test.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-58928-PROOF',
  title: 'Guardian tests parse and pass through bun test',
  async run(ctx) {
    const run = (file: string) => spawnSync(process.execPath, ['test', file], {
      cwd: root, encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, TMPDIR: ctx.universeRoot },
    });
    const source = readFileSync(join(root, target), 'utf8');
    const doors = "['rail-downgrade-guard', 'review-bin-supply', 'harness-pod-pool-gate', 'host-tailnet-reup', 'host-route-away', 'worktree-reclaim']";
    if (!source.includes(doors) || !source.includes("expect(doors.map(d => d.id)).toEqual(['resource', 'guardian-levers'])"))
      return { ok: false, reason: 'guardian door assertions are missing', diff: 'guardian door assertions are missing' };
    const actual = run(target);
    const actualOutput = `${actual.stdout}\n${actual.stderr}`;
    if (actual.status !== 0 || !/\b29 pass\b/.test(actualOutput) || !/\b0 fail\b/.test(actualOutput))
      return { ok: false, reason: 'guardian tests did not pass through bun test', diff: actualOutput.slice(-2000) };
    // An independent, isolated test file verifies both unchanged passing input and the reported broken input.
    const fixture = join(ctx.universeRoot, 'conflict-fixture.test.ts');
    writeFileSync(fixture, "import { test, expect } from 'bun:test';\ntest('unrelated', () => expect(2 + 2).toBe(4));\n");
    const clean = run(fixture);
    if (clean.status !== 0 || !/\b1 pass\b/.test(`${clean.stdout}\n${clean.stderr}`))
      return { ok: false, reason: 'unrelated test did not pass', diff: `${clean.stdout}\n${clean.stderr}`.slice(-2000) || 'No test output' };
    writeFileSync(fixture, "<<<<<<< HEAD\nconst door = 1;\n=======\nconst door = 2;\n>>>>>>> other\n");
    const broken = run(fixture);
    if (broken.status === null || broken.status === 0 || !/error/i.test(`${broken.stdout}\n${broken.stderr}`))
      return { ok: false, reason: 'synthetic conflict was not rejected by bun test', diff: `${broken.stdout}\n${broken.stderr}`.slice(-2000) || 'No test output' };
    ctx.recorder.event('guardian-test-entrance', { guardianExit: actual.status, cleanExit: clean.status, conflictExit: broken.status });
    return { ok: true };
  },
}];
