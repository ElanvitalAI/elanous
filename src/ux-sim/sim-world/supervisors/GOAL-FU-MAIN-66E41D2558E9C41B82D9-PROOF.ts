import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { codeMemberScene } from '../fleet/subagent-code-member.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const testFile = 'src/ux-sim/sim-world/fleet/subagent-code-member.test.ts';
const testName = 'subagent CODE member push-wrap-late';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-66E41D2558E9C41B82D9-PROOF',
  title: 'Named fleet test subagent CODE member push-wrap-late runs green on main',
  async run(ctx) {
    const fakeHome = join(ctx.universeRoot, 'fake-home');
    const prodTmp = join(fakeHome, '.elanous', 'worker-tmp');
    const sceneRoot = join(ctx.universeRoot, 'scene-root');
    mkdirSync(prodTmp, { recursive: true });
    mkdirSync(sceneRoot, { recursive: true });

    const run = spawnSync(process.execPath, ['test', testFile, '-t', `^${testName}$`], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 120_000,
      env: { ...process.env, HOME: fakeHome, TMPDIR: prodTmp },
    });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    if (run.error || run.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure(
        `exit=${run.status} error=${String(run.error)}\n${output.slice(-4000)}`,
        'named subagent CODE member push-wrap-late test did not pass',
      );
    }

    const direct = await codeMemberScene(sceneRoot, 'push-wrap-late');
    if (!direct.ok) {
      return simWorldFailure(JSON.stringify(direct), 'codeMemberScene push-wrap-late returned not ok');
    }

    ctx.recorder.event('named-test-green', { file: testFile, test: testName, pass: 1, fail: 0 });
    return { ok: true };
  },
}];
