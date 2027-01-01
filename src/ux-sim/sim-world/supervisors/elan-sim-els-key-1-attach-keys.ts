// Exercise the actual focused test entry point; failures and missing output are not passes.
import { spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-ELS-KEY-1-ATTACH-KEYS',
  title: 'Attach host-down and shortcut popup focused tests',
  async run(ctx) {
    const result = spawnSync('bun', ['test', 'src/els/attach-app.test.ts', 'src/els/key-bindings.test.ts'], {
      cwd: process.cwd(), encoding: 'utf8', timeout: 60_000,
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    ctx.recorder.event('focused-tests', { status: result.status, signal: result.signal, output });
    if (result.error || result.status !== 0 || !/\b100 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure('Focused attach and shortcut tests did not pass', `${result.error ?? ''} ${output}`);
    }
    return { ok: true };
  },
}];
