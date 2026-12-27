// MAIN-TYPES-CDB3BB650148: exercise the actual scene and its declaration-emission door.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { landTickBudgetFailures, runLandTickBudget } from '../op/land-tick-budget.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-CDB3BB650148-PROOF',
  title: 'Landing audit declarations expose the repair wake entry type',
  async run(ctx) {
    const failures = landTickBudgetFailures(runLandTickBudget(join(ctx.universeRoot, 'state')));
    if (failures.length !== 0) return { ok: false, reason: 'landing audit failed', diff: failures.join(', ') };
    const repo = resolve(import.meta.dir, '../../../..');
    const out = join(ctx.universeRoot, 'declarations');
    const result = spawnSync(join(repo, 'node_modules/.bin/tsgo'), [
      '--ignoreConfig', '--declaration', '--emitDeclarationOnly', '--skipLibCheck',
      '--module', 'esnext', '--moduleResolution', 'bundler', '--target', 'es2022',
      '--types', 'bun-types', '--rootDir', repo, '--outDir', out,
      'src/ux-sim/sim-world/op/land-tick-budget.ts',
    ], { cwd: repo, encoding: 'utf8', timeout: 120_000 });
    const output = (result.stdout ?? '') + (result.stderr ?? '');
    ctx.recorder.event('main-types.declarations', { status: result.status, signal: result.signal, output });
    if (result.error || result.signal || result.status !== 0 || output.trim() !== '')
      return { ok: false, reason: 'C1: declaration emission failed', diff: `${result.error ?? ''} ${output}` };
    let declaration: string;
    try {
      declaration = readFileSync(join(out, 'src/ux-sim/sim-world/op/land-tick-budget.d.ts'), 'utf8');
    } catch (error) {
      return { ok: false, reason: 'C1: emitted declaration missing', diff: String(error) };
    }
    if (!declaration.includes('export declare function runLandTickBudget(root: string)'))
      return { ok: false, reason: 'C1: exported landing audit declaration missing', diff: declaration };
    if (!declaration.includes('RepairWakeEntry[]'))
      return { ok: false, reason: 'C1: repair wake entry type missing', diff: declaration };
    return { ok: true };
  },
}];
