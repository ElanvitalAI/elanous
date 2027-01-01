import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const file = 'test/cli/pr-cli.test.ts';
const name = 'blocks landing when the injected mock-module restoration gate finds a violation before find';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-0D32128033EFB24D19A8-PROOF',
  title: 'Recovery: run the named mock-module restoration gate test on this checkout',
  async run(ctx) {
    // This scene checks the current checkout; the named test was green after repair PR #50546 landed on main.
    const run = spawnSync(process.execPath, ['test', file, '-t', name], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 120_000,
    });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    if (run.error || run.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure(`exit=${run.status} error=${String(run.error)}\n${output.slice(-4000)}`, 'named test did not pass exactly once');
    }
    ctx.recorder.event('named-test-green', { file, test: name, pass: 1, fail: 0 });
    return { ok: true };
  },
}];
