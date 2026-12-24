import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const file = 'src/ux-sim/sim-world/supervisors/GOAL-HAND-PR-CHANGED-TSC-RED-PROOF.sim.test.ts';
// Pin the observed main baseline so the proof survives this repair landing on main.
const baseline = '0abb00fe61746de9f16fe915ec63ef158c251b72';
const oldName = 'parent salvage after child exit refuses RED, carries both guides and stops at the turn budget';
const newName = 'parent salvages unfinished work as a draft when the child loses its session';
const env = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, NODE_ENV: 'test' as const, LANG: 'C.UTF-8', FORCE_COLOR: '0' };

function run(cwd: string, name: string) {
  const r = spawnSync(process.execPath, ['test', file, '-t', name], { cwd, env, encoding: 'utf8', timeout: 120_000 });
  return { status: r.status, error: r.error, signal: r.signal, output: `${r.stdout ?? ''}\n${r.stderr ?? ''}` };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-DE710F047F352A5FC7C5-PROOF',
  title: 'The original main failure and the corrected unfinished salvage contract',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'fu-main-de710-'));
    const checkout = join(root, 'main');
    try {
      const clone = spawnSync('git', ['clone', '--shared', '--no-checkout', repo, checkout], { cwd: root, env, encoding: 'utf8', timeout: 120_000 });
      if (clone.error || clone.status !== 0) return { ok: false, diff: `Cannot clone main: ${clone.error?.message ?? clone.stderr}` };
      const checkoutMain = spawnSync('git', ['checkout', '--detach', baseline], { cwd: checkout, env, encoding: 'utf8', timeout: 120_000 });
      if (checkoutMain.error || checkoutMain.status !== 0) return { ok: false, diff: `Cannot prepare main: ${checkoutMain.error?.message ?? checkoutMain.stderr}` };
      if (existsSync(join(repo, 'node_modules'))) symlinkSync(join(repo, 'node_modules'), join(checkout, 'node_modules'), 'dir');
      const before = run(checkout, oldName);
      if (before.error || before.signal || before.status !== 1 || !before.output.includes(`(fail) ${oldName}`) || !before.output.includes('Expected length: 2') || !before.output.includes('Received length: 1'))
        return { ok: false, diff: `Original main failure not reproduced:\n${before.output}` };
      const after = run(repo, newName);
      if (after.error || after.signal || after.status !== 0 || !after.output.includes(`(pass) ${newName}`) || !/\b1 pass\b/.test(after.output) || !/\b0 fail\b/.test(after.output))
        return { ok: false, diff: `Updated test did not pass:\n${after.output}` };
      ctx.recorder.event('recovery.main-red', { test: oldName, status: before.status });
      ctx.recorder.event('recovery.updated-green', { test: newName, status: after.status });
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
