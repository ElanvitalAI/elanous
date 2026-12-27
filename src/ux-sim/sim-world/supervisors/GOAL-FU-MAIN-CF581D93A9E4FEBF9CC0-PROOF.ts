import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const TEST_FILE = 'src/ux-sim/sim-world/fleet/subagent-code-member.test.ts';

function runNamedTest(name: string) {
  const res = spawnSync(process.execPath, ['test', TEST_FILE, '-t', name], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 120_000,
  });
  const output = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
  assert.equal(res.status, 0, `named test "${name}" failed or timed out: ${output}`);
  assert.match(output, /^\s*1 pass\s*$/m, `expected 1 pass for "${name}": ${output}`);
  assert.match(output, /^\s*0 fail\s*$/m, `expected 0 fail for "${name}": ${output}`);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-CF581D93A9E4FEBF9CC0-PROOF',
  title: 'FU-MAIN-CF581D93A9E4FEBF9CC0: subagent CODE member push-wrap-tools-out and push-wrap-mixed pass',
  async run(ctx) {
    runNamedTest('subagent CODE member push-wrap-tools-out');
    runNamedTest('subagent CODE member push-wrap-mixed');
    ctx.recorder.event('recovery.test-failure', {
      namedTest: 'subagent CODE member push-wrap-tools-out',
      repairedTest: 'subagent CODE member push-wrap-mixed',
      result: '1 pass 0 fail each',
    });
    return { ok: true };
  },
}];
