import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const testFile = 'src/self-implement/l8-merge-queue.test.ts';
const testName = 'non-landing evaluation reports non-next.md conflicts and does not run tests or push';
const repo = resolve(import.meta.dir, '../../../..');

// The sealed pregate receipt named this focused L8 test as the failing path.
// Keep the proof on that exact test so a repaired head cannot claim unrelated evidence.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-7B8EEBFAB6351CC35062-PROOF',
  title: 'The reported L8 non-landing conflict test runs and passes',
  async run(ctx) {
    const result = spawnSync(process.execPath, ['test', testFile, '-t', testName], {
      cwd: repo, encoding: 'utf8', timeout: 30_000,
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    ctx.recorder.event('recovery.test-failure', { testFile, testName, status: result.status, output });
    if (result.error || result.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure(output.slice(-3000), `reported test failed or did not run: ${result.error?.message ?? result.status}`);
    }
    return { ok: true };
  },
}];
