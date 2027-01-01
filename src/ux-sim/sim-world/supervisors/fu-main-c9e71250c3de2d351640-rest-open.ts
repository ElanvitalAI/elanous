import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const testFile = 'src/ux-sim/sim-world/supervisors/GOAL-SPOT-REVIEW-BODY-CAPS-PROOF.sim.test.ts';
const targetName = 'sign-failed: HQ withholds success and retains the outbox for recovery';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-C9E71250C3DE2D351640-REST-OPEN',
  title: 'Spot review body caps sign-failed outbox retention and pinned suite remain green',
  async run(ctx) {
    // Runs the shipped GOAL-SPOT-REVIEW-BODY-CAPS-PROOF suite (placeSelfReview entry)
    // to verify both the recorded sign-failed case (C1/U1) and pinned main cases (E1).
    const fullResult = spawnSync(process.execPath, ['test', testFile], {
      cwd: repo,
      encoding: 'utf8',
      timeout: 120_000,
    });
    const fullOutput = `${fullResult.stdout ?? ''}\n${fullResult.stderr ?? ''}`;
    ctx.recorder.event('spot-review-body-caps-suite', {
      status: fullResult.status,
      signal: fullResult.signal,
      output: fullOutput,
    });
    if (
      fullResult.error ||
      fullResult.signal ||
      fullResult.status !== 0 ||
      !/^\s*9 pass\s*$/m.test(fullOutput) ||
      !/^\s*0 fail\s*$/m.test(fullOutput)
    ) {
      return simWorldFailure(
        'GOAL-SPOT-REVIEW-BODY-CAPS-PROOF.sim.test.ts did not pass all 9 tests with 0 failures',
        fullResult.error?.message ?? fullOutput.slice(-2000),
      );
    }

    const targetedResult = spawnSync(
      process.execPath,
      ['test', testFile, '--test-name-pattern', `^${targetName}$`],
      {
        cwd: repo,
        encoding: 'utf8',
        timeout: 120_000,
      },
    );
    const targetedOutput = `${targetedResult.stdout ?? ''}\n${targetedResult.stderr ?? ''}`;
    ctx.recorder.event('spot-review-body-caps-sign-failed', {
      status: targetedResult.status,
      signal: targetedResult.signal,
      output: targetedOutput,
    });
    if (
      targetedResult.error ||
      targetedResult.signal ||
      targetedResult.status !== 0 ||
      !/^\s*1 pass\s*$/m.test(targetedOutput) ||
      !/^\s*0 fail\s*$/m.test(targetedOutput)
    ) {
      return simWorldFailure(
        `${targetName} did not pass with 1 pass and 0 fail`,
        targetedResult.error?.message ?? targetedOutput.slice(-2000),
      );
    }

    return { ok: true };
  },
}];
