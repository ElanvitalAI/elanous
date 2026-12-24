import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const BASE = '33355d35e6193250a977bc9864c7ca4fc5a465e1';
const SCENE = 'src/ux-sim/sim-world/op/land-tick-budget.ts';
const TEST = 'src/ux-sim/sim-world/op/land-tick-budget.sim.test.ts';
const NAME = 'S2: the landing auditor heals every class with an owner row, verifies and climbs the succession';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-AECC266BCBFDC34CEBF3-PROOF',
  title: 'The landing audit scenario fails on recorded main and passes with the repair',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const dir = mkdtempSync(join(tmpdir(), 'landing-audit-proof-'));
    const tree = join(dir, 'tree');
    try {
      const repaired = readFileSync(join(repo, SCENE));
      const original = execFileSync('git', ['show', `${BASE}:${SCENE}`], { cwd: repo });
      const archive = join(dir, 'base.tar');
      mkdirSync(tree);
      execFileSync('git', ['archive', '--output', archive, BASE], { cwd: repo, stdio: 'pipe' });
      execFileSync('tar', ['-xf', archive, '-C', tree], { stdio: 'pipe' });
      symlinkSync(join(repo, 'node_modules'), join(tree, 'node_modules'), 'dir');
      const check = () => {
        const run = spawnSync(process.execPath, ['test', TEST, '-t', NAME], { cwd: tree, encoding: 'utf8', timeout: 120_000 });
        if (run.error || run.signal || run.status === null) throw run.error ?? new Error(`test interrupted: ${run.signal}`);
        return { status: run.status, output: run.stdout + run.stderr };
      };
      writeFileSync(join(tree, SCENE), original);
      const before = check();
      writeFileSync(join(tree, SCENE), repaired);
      const after = check();
      ctx.recorder.event('landing-audit.reproduction', { base: BASE, before: before.output, after: after.output });
      if (before.status !== 1 || !before.output.includes(`(fail) ${NAME}`) || !/\b0 pass\b/.test(before.output) || !/\b1 fail\b/.test(before.output))
        return { ok: false, reason: 'E1: recorded main did not reproduce the named failure', diff: before.output };
      if (after.status !== 0 || !after.output.includes(`(pass) ${NAME}`) || !/\b1 pass\b/.test(after.output) || !/\b0 fail\b/.test(after.output))
        return { ok: false, reason: 'C1: the repaired named test did not pass', diff: after.output };
      return { ok: true };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
