import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-FU-MAIN-7A4A9B8732305F9D6245-PROOF';
const testFile = 'src/ux-sim/sim-world/supervisors/GOAL-READINESS-MANUAL-CHECKLISTS-PROOF.test.ts';
const testName = 'the manual is exactly the generated section and kind selection is strict';
const root = resolve(import.meta.dir, '../../../..');

export function passedNamedTest(status: number | null, output: string): boolean {
  return status === 0 && /(?:^|\n)\s*1 pass\s*(?:\n|$)/.test(output)
    && /(?:^|\n)\s*0 fail\s*(?:\n|$)/.test(output);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Recovery: run the named readiness manual check on the current checkout',
  async run(ctx) {
    const run = spawnSync(process.execPath, ['test', testFile, '-t', testName], {
      cwd: root, encoding: 'utf8', timeout: 60_000,
    });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    if (run.error || !passedNamedTest(run.status, output)) {
      return simWorldFailure(`exit=${run.status}; error=${run.error?.message ?? 'none'}\n${output.slice(-5000)}`,
        `${id}: named test failed or did not run`);
    }
    ctx.recorder.event('recovery.named-test-green', { testFile, testName, pass: 1, fail: 0 });
    return { ok: true };
  },
}];
