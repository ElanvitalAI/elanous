import { cpSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-FEATURE-PLUGIN-POINTS-REST-LINT-GATE',
  title: 'Standalone lint rejects browser surface feature imports',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'lint-repo');
    const surfaces = join(root, 'apps/desktop/src/browser/surfaces/nested');
    mkdirSync(surfaces, { recursive: true });
    mkdirSync(join(root, 'scripts'), { recursive: true });
    cpSync(join(repo, 'package.json'), join(root, 'package.json'));
    cpSync(join(repo, 'scripts/browser-surface-import-lint.ts'), join(root, 'scripts/browser-surface-import-lint.ts'));
    symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir');
    const run = () => spawnSync(process.execPath, ['run', 'lint'], { cwd: root, encoding: 'utf8', timeout: 30000 });
    const file = join(surfaces, 'fixture.ts');
    writeFileSync(file, "export const safe = true;\n");
    const clean = run();
    writeFileSync(file, "import '../../features/world/index.js';\n");
    const bad = run();
    const checks: Array<[string, unknown, unknown]> = [
      ['clean lint exit', clean.status, 0],
      ['violation lint exit', bad.status, 1],
      ['violation diagnostic', bad.stderr.includes('apps/desktop/src/browser/surfaces/nested/fixture.ts: surface must not import feature: ../../features/world/index.js'), true],
    ];
    for (const [name, actual, expected] of checks) {
      ctx.recorder.event('lint.check', { name, actual, expected });
      if (actual !== expected) return { ok: false, diff: `${name}: expected ${expected}, got ${actual}; stderr: ${bad.stderr}` };
    }
    return { ok: true };
  },
}];
