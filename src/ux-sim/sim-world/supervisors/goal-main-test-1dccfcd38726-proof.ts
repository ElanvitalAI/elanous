// GOAL-MAIN-TEST-1DCCFCD38726-PROOF — run the actual standalone bundle load gate.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TEST-1DCCFCD38726-PROOF',
  title: 'Standalone Atelier main loads in Node',
  async run(ctx) {
    const cwd = resolve(import.meta.dir, '../../../..');
    const env = { ...process.env, HOME: ctx.universeRoot, TMPDIR: ctx.universeRoot, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
    const hooks = spawnSync('node', ['--print', 'typeof require("node:module").registerHooks'], { cwd, env, encoding: 'utf8' });
    if (hooks.status !== 0 || hooks.stdout.trim() !== 'function') return simWorldFailure('Node registerHooks unavailable', hooks.stderr || 'Node registerHooks unavailable');
    const result = spawnSync(process.execPath, ['test', 'apps/desktop/test/electron-builder-atelier.test.ts', '-t', 'the built standalone main loads in Node'], { cwd, env, encoding: 'utf8' });
    ctx.recorder.event('standalone-main-test', { status: result.status, output: result.stderr });
    if (result.status !== 0 || !result.stderr.includes('1 pass') || !result.stderr.includes('0 fail')) {
      return simWorldFailure('standalone main load test did not pass', result.stderr || result.error?.message || 'no test output');
    }
    const mutation = spawnSync(process.execPath, ['test', 'apps/desktop/test/electron-builder-atelier.test.ts', '-t', 'removing the SQLite repair breaks the standalone main load'], { cwd, env, encoding: 'utf8' });
    ctx.recorder.event('standalone-main-mutation-test', { status: mutation.status, output: mutation.stderr });
    if (mutation.status !== 0 || !mutation.stderr.includes('1 pass') || !mutation.stderr.includes('0 fail')) {
      return simWorldFailure('standalone main mutation test did not pass', mutation.stderr || mutation.error?.message || 'no test output');
    }
    return { ok: true };
  },
}];
