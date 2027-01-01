// Run the shared check itself: it discovers App Router pages and checks both maturity surfaces.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-1389EBC97734FA05E61CB770-PROOF',
  title: 'Existing PWA pages have exactly one maturity grade',
  async run(ctx) {
    const result = spawnSync(process.execPath, ['test', 'src/maturity/feature-maturity.test.ts'], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 90_000,
      env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    const passed = result.status === 0 && output.includes('(pass) feature maturity across surfaces > each existing PWA page has exactly one PWA grade') && output.includes('4 pass') && output.includes('0 fail');
    ctx.recorder.event('shared-check', { passed, status: result.status });
    return passed ? { ok: true } : { ok: false, diff: `shared maturity check did not pass: ${output.slice(-3000)}` };
  },
}];
