import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

const testFile = 'src/ux-sim/sim-world/fleet/subagent-no-stall.test.ts';
const testName = 'SUBAGENT-NO-STALL-THREAD-DIES passes in both SimKit engines';
const repo = resolve(import.meta.dir, '../../../..');

// Original fixture at 4943cd0e0b4d12f3cfa82015173195c2ebebb4ac: 0 pass, 1 fail;
// fixture repair cd9bc43cdc: 1 pass, 0 fail. Both runs used the test below.
// Bun's test process owns and shuts down its workers; the scene checks the real
// test's process exit, rather than leaving worker threads in the SimKit runner.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-52665729DF75F9FF91C2-PROOF',
  title: 'The real thread-death regression test passes in both engines',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const result = spawnSync(process.execPath, ['test', testFile, '-t', testName], {
      cwd: repo, encoding: 'utf8', timeout: 30_000,
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    ctx.recorder.event('recovery.test-failure', { testFile, testName, status: result.status, output });
    if (result.error || result.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure(output.slice(-3000), `thread-death test failed or did not finish: ${result.error?.message ?? result.status}`);
    }
    return { ok: true };
  },
}];
