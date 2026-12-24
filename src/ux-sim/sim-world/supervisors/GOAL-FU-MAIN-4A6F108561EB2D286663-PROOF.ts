import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const file = 'scripts/release-loop/gate-pod-stall.test.ts';
const name = 'judgment (0.2.30): a stalled sweep lands on the ledger as an executed failure (unmeasured) that `resume --waive gate` accepts';
const root = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-4A6F108561EB2D286663-PROOF',
  title: 'Run the recorded stalled gate judgment check',
  async run(ctx) {
    const test = spawnSync('bun', ['test', file, '-t', 'judgment'], {
      cwd: root, encoding: 'utf8', timeout: 120_000,
      env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
    });
    const output = `${test.stdout ?? ''}\n${test.stderr ?? ''}`;
    if (test.error || test.status !== 0 || !output.includes(`(pass) ${name}`) || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure(`status=${test.status}, error=${String(test.error ?? '')}\n${output.slice(-3000)}`, 'Recorded check did not pass');
    }
    ctx.recorder.event('recovery.test-failure', { file, name, pass: 1, fail: 0, repairRemoval: 'not-measured' });
    return { ok: true };
  },
}];
