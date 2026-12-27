// Exercise the real React screens on Korean, English and language-unknown devices.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-SCREENS-SPEAK-BOTH-LANGUAGES',
  title: 'Design screens follow the reader language',
  async run(ctx) {
    const test = join(import.meta.dir, '../../../../apps/pwa/src/components/design/design-screen-language.test.tsx');
    const result = spawnSync('bun', ['test', test], { encoding: 'utf8', timeout: 30000, env: { ...process.env, TMPDIR: ctx.universeRoot } });
    ctx.recorder.event('design-language', { seed: ctx.seed, status: result.status, output: result.stderr });
    return result.status === 0 && result.stderr.includes('3 pass') ? { ok: true } : simWorldFailure('Design language screen test failed', `${result.error ?? ''}\n${result.stdout}\n${result.stderr}`);
  },
}];
