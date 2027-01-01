import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const testFile = 'src/cli/land-graph-cli.e2e.test.ts';
const testName = 'hold → land 1 · refuse-isolation 2 · race 4/5 · hold 3 stays';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-8907FFBACF5303362B79-PROOF',
  title: 'Land graph holds, train lands and refuses independently',
  async run(ctx) {
    const result = spawnSync(process.execPath, ['test', testFile, '--test-name-pattern', testName], {
      cwd: repo,
      encoding: 'utf8',
      timeout: 150_000,
      env: { ...process.env, TMPDIR: ctx.universeRoot },
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    ctx.recorder.event('land-graph.e2e', { status: result.status, signal: result.signal, output });
    if (result.status !== 0 || !output.includes('1 pass') || !output.includes('0 fail') || !output.includes(testName)) {
      const expectedFailure = output.includes('1:wait') && output.includes('2:wait') && output.includes('1:land') && output.includes('2:land');
      return simWorldFailure(output || `test exited ${result.status} (${result.signal ?? 'no signal'})`, expectedFailure ? 'The land graph CLI scratch-universe test fails' : 'The test did not produce the expected review-wait failure');
    }
    return { ok: true };
  },
}];
