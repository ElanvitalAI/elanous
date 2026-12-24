import { spawnSync, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const BASE = '993042205cb1641d83473c6f19e07327b1bd5427';
const FILE = 'src/ux-sim/sim-world/supervisors/TRAIN-INDIVIDUAL-HOST-SLOT-RESERVE.test.ts';
const NAME = 'R7-2 · the reserved host fills up before the check starts: its slot is given back and the check runs on the next host';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-7264125A6BD11DA7EC77-PROOF',
  title: 'The reserved host fallback passes with the repaired fixture and fails without it',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const dir = mkdtempSync(join(ctx.universeRoot, 'slot-proof-'));
    const tree = join(dir, 'tree');
    try {
      const fixed = readFileSync(join(repo, FILE));
      const original = execFileSync('git', ['show', `${BASE}:${FILE}`], { cwd: repo });
      const archive = join(dir, 'base.tar');
      mkdirSync(tree);
      execFileSync('git', ['archive', '--output', archive, BASE], { cwd: repo, stdio: 'pipe' });
      execFileSync('tar', ['-xf', archive, '-C', tree], { stdio: 'pipe' });
      symlinkSync(join(repo, 'node_modules'), join(tree, 'node_modules'), 'dir');
      const check = () => {
        const run = spawnSync(process.execPath, ['test', FILE, '-t', NAME, '--verbose'], { cwd: tree, encoding: 'utf8', timeout: 120_000 });
        if (run.error || run.signal) throw run.error ?? new Error(`test interrupted: ${run.signal}`);
        return { status: run.status, output: run.stdout + run.stderr };
      };
      writeFileSync(join(tree, FILE), original);
      const before = check();
      writeFileSync(join(tree, FILE), fixed);
      const after = check();
      ctx.recorder.event('slot-reserve.reproduction', { base: BASE, before: before.output, after: after.output });
      if (before.status !== 1 || !before.output.includes(NAME) || !/\b1 fail\b/.test(before.output))
        return { ok: false, reason: 'E1: baseline did not reproduce the named failure', diff: before.output };
      if (after.status !== 0 || !/\b1 pass\b/.test(after.output) || !/\b0 fail\b/.test(after.output) || !/Ran 1 test across 1 file/.test(after.output))
        return { ok: false, reason: 'C1: repaired test did not pass', diff: after.output };
      return { ok: true };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
