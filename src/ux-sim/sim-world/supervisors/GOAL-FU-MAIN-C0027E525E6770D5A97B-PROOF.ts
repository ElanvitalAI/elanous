import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-FU-MAIN-C0027E525E6770D5A97B-PROOF';
const testFile = 'scripts/release-loop/release-branch.test.ts';
const testName = 'RELEASE-APPEND-SCOPE-SKIP: export-check resume plans only the verified JSON reader test';
const root = resolve(import.meta.dir, '../../../..');

export function evaluateTestRun(status: number | null, output: string): boolean {
  return status === 0 && /\b[1-9]\d* pass\b/.test(output) && /\b0 fail\b/.test(output);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Recovery: named release resume test passes on the current checkout',
  async run(ctx) {
    // A private HOME avoids acquiring the real machine's shared OP-seat lock.
    const home = join(ctx.universeRoot, 'release-test-home');
    mkdirSync(home, { recursive: true });
    const run = spawnSync('bun', ['test', testFile, '--test-name-pattern', testName], {
      cwd: root, env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 120_000,
    });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    if (!evaluateTestRun(run.status, output)) {
      return simWorldFailure(`exit=${run.status}; error=${run.error?.message ?? 'none'}\n${output.slice(-5000)}`, `${id}: focused test failed or did not run`);
    }
    ctx.recorder.event('recovery.test-green', { testFile, testName });
    return { ok: true };
  },
}];
