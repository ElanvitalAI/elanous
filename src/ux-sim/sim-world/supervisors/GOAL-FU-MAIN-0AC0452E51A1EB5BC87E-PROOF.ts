import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-FU-MAIN-0AC0452E51A1EB5BC87E-PROOF';
const testFile = 'scripts/ratchets/path-case-twins.test.ts';
const testName = 'no two tracked files with different content have names that differ only in case';
const root = resolve(import.meta.dir, '../../../..');

export function passed(status: number | null, output: string): boolean {
  return status === 0 && /^\s*1 pass\s*$/m.test(output) && /^\s*0 fail\s*$/m.test(output);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Recovery: the named path case test runs on the current checkout',
  async run(ctx) {
    const run = spawnSync(process.execPath, ['test', testFile, '--test-name-pattern', testName], {
      cwd: root, encoding: 'utf8', timeout: 120_000,
    });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    if (!passed(run.status, output)) {
      return simWorldFailure(`exit=${run.status}; error=${run.error?.message ?? 'none'}\n${output.slice(-5000)}`, `${id}: named test failed or did not run`);
    }
    ctx.recorder.event('recovery.test-green', { testFile, testName, output: output.slice(-500) });
    return { ok: true };
  },
}];
