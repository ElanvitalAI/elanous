import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldScenarios as spotScenarios } from '../ops/spot-different-still-works.js';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const file = 'src/ux-sim/sim-world/ops/spot-different-still-works.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-71906A93B779-PROOF',
  title: 'Spot event lookup meets the compiler target',
  async run(ctx) {
    const check = spawnSync(resolve(root, 'node_modules/.bin/tsgo'), [
      '--ignoreConfig', '--noEmit', '--strict', '--skipLibCheck', '--target', 'es2022',
      '--module', 'esnext', '--moduleResolution', 'bundler', '--types', 'bun-types', file,
    ], { cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
    if (check.error || (check.status !== 0 && check.status !== 1 && check.status !== 2) || (check.status !== 0 && !check.stdout.includes('error TS')))
      return { ok: false, diff: `Compiler did not finish: ${check.error ?? check.stderr}` };
    const diagnostics = check.stdout.split('\n').filter(line => line.startsWith(`${file}(`));
    ctx.recorder.event('spot.typecheck', { targetDiagnostics: diagnostics });
    if (diagnostics.length !== 0) return { ok: false, diff: diagnostics.join('\n') };
    const scene = spotScenarios[0];
    if (!scene) return { ok: false, diff: 'Spot worker scene missing' };
    return scene.run(ctx);
  },
}];
