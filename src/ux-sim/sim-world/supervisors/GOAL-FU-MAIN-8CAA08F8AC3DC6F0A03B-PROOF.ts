import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repoRoot = resolve(import.meta.dir, '../../../..');
const file = 'src/ux-sim/sim-world/fleet/subagent-code-member.test.ts';
const pattern = 'subagent CODE member (push-wrap-broken-file|push-wrap-mixed)$';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-8CAA08F8AC3DC6F0A03B-PROOF',
  title: 'Recovery: run push-wrap-broken-file and repaired push-wrap-mixed on this checkout',
  async run(ctx) {
    const run = spawnSync(process.execPath, ['test', file, '-t', pattern], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 60_000,
    });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    if (run.error || run.status !== 0 || !/\b2 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure(
        `exit=${run.status} error=${String(run.error)}\n${output.slice(-4000)}`,
        'named recovery tests did not pass (expected 2 pass / 0 fail)',
      );
    }
    ctx.recorder.event('named-test-green', {
      file,
      tests: ['subagent CODE member push-wrap-broken-file', 'subagent CODE member push-wrap-mixed'],
      pass: 2,
      fail: 0,
    });
    return { ok: true };
  },
}];
