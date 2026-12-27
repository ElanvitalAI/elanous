import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repoRoot = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CLEAR-SUITE-7BA922FA2DE8-PROOF',
  title: 'Clear suite baseline and isolated repair proof',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'home');
    const tmp = join(ctx.universeRoot, 'tmp');
    const state = join(ctx.universeRoot, 'state');
    for (const dir of [home, tmp, state]) mkdirSync(dir, { recursive: true });
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), TMPDIR: tmp, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'test' };
    delete env.ELANOUS_CAPSULE_PROD_DISPATCH;
    delete env.ELANOUS_CONFIG_DIR;
    for (const file of ['scripts/public-export-identifier-gate.test.ts', 'src/harness/harness-cli-sink.test.ts']) {
      const result = spawnSync('bun', ['test', file], { cwd: repoRoot, env, encoding: 'utf8', timeout: 90_000 });
      ctx.recorder.event('focused-test', { file, exit: result.status, signal: result.signal, error: result.error?.message });
      if (result.error || result.signal || result.status !== 0) {
        return simWorldFailure('focused-test-failed', `${file}: ${result.error?.message ?? result.signal ?? result.status}\n${result.stderr.slice(-3000)}`);
      }
    }
    return simWorldFailure('suite-not-fully-measured', 'Remaining reported suite failures have not been reproduced and verified.');
  },
}];
