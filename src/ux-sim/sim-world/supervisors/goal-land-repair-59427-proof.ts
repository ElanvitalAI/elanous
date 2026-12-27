import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-59427-PROOF',
  title: 'Both main and the PR survive repair and landing reads the reviewed repaired head',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const test = 'src/ux-sim/sim-world/supervisors/pr-lead-repair.test.ts';
    const result = spawnSync(process.execPath, ['test', test], { cwd: root, encoding: 'utf8', timeout: 120_000 });
    const output = result.stdout + result.stderr;
    if (result.status !== 0 || !output.includes('3 pass') || !output.includes('0 fail')) {
      return simWorldFailure('The real repair and landing test did not pass', output.slice(-4000));
    }
    ctx.recorder.event('land-repair-59427', { focusedTests: 3, status: 'passed' });
    return { ok: true };
  },
}];
