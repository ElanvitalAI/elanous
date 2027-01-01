import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const name = 'the production no-options call uses the default generator and native axis bridge';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-45D829F90ED83EF5ED13-REST-REMAINING',
  title: 'Default research turn fans out through the native bridge',
  async run(ctx) {
    // The existing regression enters the production no-options call, replacing only external dependencies.
    const result = spawnSync(process.execPath, ['test', 'src/auto-research/research-turn-default-options.test.ts', '--test-name-pattern', `^${name}$`], {
      cwd: repo, encoding: 'utf8', timeout: 120_000,
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    ctx.recorder.event('research-turn-default-options-regression', { status: result.status, signal: result.signal, output });
    if (result.error || result.signal || result.status !== 0 || !/^\s*1 pass\s*$/m.test(output) || !/^\s*0 fail\s*$/m.test(output)) {
      return simWorldFailure('The default research turn regression did not complete with one passing test and zero failures', result.error?.message ?? output.slice(-2000));
    }
    return { ok: true };
  },
}];
