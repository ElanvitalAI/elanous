// Exercise the real nested settings cards through their DOM and languagechange event.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SETTINGS-SCREEN-IN-SCREEN-LANGUAGE-REST-REMAINING',
  title: 'Nested settings cards follow language changes',
  async run(ctx) {
    const test = join(import.meta.dir, '../../../../apps/pwa/src/components/settings/settings-language.dom.test.tsx');
    const result = spawnSync('bun', ['test', test], { encoding: 'utf8', timeout: 30000, env: { ...process.env, TMPDIR: ctx.universeRoot } });
    ctx.recorder.event('settings-language', { status: result.status, output: result.stderr });
    return result.status === 0 && result.stderr.includes('1 pass')
      ? { ok: true }
      : simWorldFailure('Nested settings language test failed', `${result.error ?? ''}\n${result.stdout}\n${result.stderr}`);
  },
}];
