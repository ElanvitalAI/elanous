// The terminal preview is the actual text written by Settings to its terminal.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EN-SCREENS-SETTINGS',
  title: 'Settings terminal preview follows the screen language',
  async run(ctx) {
    const test = join(import.meta.dir, '../../../../apps/pwa/src/components/settings/terminal-preview-language.test.tsx');
    const result = spawnSync('bun', ['test', test], { encoding: 'utf8', env: { ...process.env, TMPDIR: ctx.universeRoot } });
    const output = result.stdout + result.stderr;
    ctx.recorder.event('terminal-preview-language', { status: result.status, output });
    return result.status === 0 && output.includes('1 pass')
      ? { ok: true }
      : simWorldFailure('Settings terminal preview language test failed', output);
  },
}];
