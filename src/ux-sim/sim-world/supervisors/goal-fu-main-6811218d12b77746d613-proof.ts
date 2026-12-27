import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const source = 'src/ux-sim/sim-world/land/train-gates-without-types.ts';
const test = 'src/ux-sim/sim-world/land/train-gates-without-types.test.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-6811218D12B77746D613-PROOF',
  title: 'Train gates scene tests and typecheck on the checked-out tree',
  async run(ctx) {
    const tests = spawnSync(process.execPath, ['test', test], {
      cwd: root, env: { ...process.env, TMPDIR: ctx.universeRoot }, encoding: 'utf8', timeout: 120000,
    });
    const output = tests.stdout + tests.stderr;
    if (tests.error || tests.signal || tests.status !== 0 || !/\b12 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure(`focused tests failed: ${tests.error?.message ?? tests.signal ?? output.slice(-4000)}`, 'focused-tests');
    }
    const types = spawnSync(join(root, 'node_modules/.bin/tsgo'), ['--ignoreConfig', '--noEmit', '--skipLibCheck', '--strict', '--target', 'ES2022', '--module', 'ESNext', '--moduleResolution', 'bundler', '--types', 'bun-types', source], {
      cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024,
    });
    if (types.error || types.signal || types.status !== 0) {
      return simWorldFailure(`targeted typecheck failed: ${types.error?.message ?? types.signal ?? (types.stdout + types.stderr).slice(0, 4000)}`, 'targeted-typecheck');
    }
    // Main was already green: there is no repair to remove and no red mutation is claimed.
    ctx.recorder.event('main-types.recovery', { tests: 12, typecheck: 'passed', repairRemoval: 'not-applicable' });
    return { ok: true };
  },
}];
