// Drive the actual attach app through its focused integration tests, with only outside devices faked.
import { spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-ELS-KEY-3-SIM-SIDE-TAB',
  title: 'ctrl+b I opens sim side tab with seat and remote fallback',
  async run(ctx) {
    const cases = [
      'targets the real sim door and runs the selected Elan scene',
      'remote tab without a seat resolves its title and never sends keys',
      'remote tab with no matching scene shows a notice without sending keys',
      'explains when a title has no scene',
    ];
    for (const name of cases) {
      const result = spawnSync(process.execPath, ['test', 'src/els/right-panel-attach.test.ts', '-t', name], {
        cwd: process.cwd(), encoding: 'utf8',
      });
      const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      ctx.recorder.event('focused-test', { name, status: result.status, signal: result.signal, output });
      if (result.error || result.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
        return simWorldFailure(`Focused test did not pass: ${name}`, `${result.error ?? ''}\n${output}`);
      }
    }
    return { ok: true };
  },
}];
