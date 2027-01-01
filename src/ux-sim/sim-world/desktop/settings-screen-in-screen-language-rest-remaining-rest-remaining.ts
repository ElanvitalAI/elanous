// SETTINGS-SCREEN-IN-SCREEN-LANGUAGE-REST-REMAINING-REST-REMAINING — Settings diagnostics follow the selected screen language.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SETTINGS-SCREEN-IN-SCREEN-LANGUAGE-REST-REMAINING-REST-REMAINING',
  title: 'Settings diagnostics follow the selected screen language',
  async run(ctx) {
    const test = join(import.meta.dir, '../../../../apps/pwa/src/components/settings/settings-diagnostics-language.test.tsx');
    const result = spawnSync('bun', ['test', test], {
      encoding: 'utf8', timeout: 30000,
      env: { ...process.env, TMPDIR: ctx.universeRoot },
    });
    ctx.recorder.event('settings-diagnostics-language', { status: result.status, output: result.stdout });
    return result.status === 0 && (result.stdout + result.stderr).includes('3 pass')
      ? { ok: true }
      : simWorldFailure('Settings diagnostics language test failed', `${result.error ?? ''}\n${result.stdout}\n${result.stderr}`);
  },
}];
