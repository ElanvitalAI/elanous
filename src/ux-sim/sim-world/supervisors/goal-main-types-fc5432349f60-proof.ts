// The original failure is a compiler diagnostic; exercise the actual test and its TypeScript import graph.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const file = 'src/kit/ops-values/capacity-admission.sim.test.ts';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-FC5432349F60-PROOF',
  title: 'Tick stage type preserves CPU group policy',
  async run(ctx) {
    const env = { ...process.env, TMPDIR: ctx.universeRoot, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
    const typecheck = spawnSync(resolve(root, 'node_modules/.bin/tsgo'), [
      '--ignoreConfig', '--noEmit', '--skipLibCheck', '--strict', '--target', 'ES2022', '--module', 'ESNext',
      '--moduleResolution', 'bundler', '--esModuleInterop', '--types', 'bun-types', file,
    ], { cwd: root, env, encoding: 'utf8' });
    if (typecheck.status !== 0) return { ok: false, diff: `capacity typecheck failed: ${typecheck.stdout}${typecheck.stderr}` };
    const test = spawnSync(process.execPath, ['test', file], { cwd: root, env, encoding: 'utf8' });
    if (test.status !== 0) return { ok: false, diff: `capacity admission failed: ${test.stdout}${test.stderr}` };
    return { ok: true };
  },
}];
