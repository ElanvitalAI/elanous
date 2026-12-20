import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { buildOverlay } from '../../../../scripts/land/tsc-dts-overlay.js';
import { git } from '../../../../scripts/land/tsc-radius-process.js';
import { loadTscRadiusPolicy } from '../../../kit/tsc-radius/live.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const remedy = 'apps/desktop/src/doctor-remedy.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHANGED-TSC-PWA-DOCTOR-REMEDY-IMPORT',
  title: 'A kit-only change resolves both desktop remedy imports in changed-tsc',
  async run(ctx) {
    const scratch = mkdtempSync(join(ctx.universeRoot, 'changed-tsc-'));
    const tree = join(scratch, 'tree');
    const put = (file: string, body: string) => {
      mkdirSync(dirname(join(tree, file)), { recursive: true });
      writeFileSync(join(tree, file), body);
    };
    const source = readFileSync(join(repo, remedy), 'utf8');
    put(remedy, source);
    for (const config of ['tsconfig.json', 'tsconfig.gate.json', 'tsconfig.pwa-env.json']) {
      put(config, readFileSync(join(repo, config), 'utf8'));
    }
    // Keep the import forms and relative paths, without pulling the whole CLI into this compiler fixture.
    put('src/platform/win-node-install.ts', "export { findPartSync } from '../../apps/desktop/src/doctor-remedy.js';");
    put('src/cli/doctor-cli.ts', "export const load = () => import('../../apps/desktop/src/doctor-remedy.js');");
    const kit = 'src/kit/probe.ts';
    put(kit, "import '../platform/win-node-install.js';\nimport '../cli/doctor-cli.js';\n");
    git(tree, ['init', '-q']);
    git(tree, ['add', '.']);
    symlinkSync(join(repo, 'node_modules'), join(tree, 'node_modules'), 'dir');
    const policy = loadTscRadiusPolicy();
    policy.dts.dir = join(scratch, 'overlays');
    const cache = join(scratch, 'cache');
    mkdirSync(cache);
    const overlay = buildOverlay(tree, { dir: cache, main: 'base', kind: 'reuse', extraRoots: [], ms: 0 },
      [kit], policy, { extendsConfig: 'tsconfig.pwa-env.json' });
    const check = (phase: string) => {
      const result = spawnSync(process.execPath, [join(repo, 'node_modules/typescript/bin/tsc'), '--noEmit', '-p', overlay.config],
        { cwd: overlay.dir, encoding: 'utf8' });
      const output = result.stdout + result.stderr;
      ctx.recorder.event('changed-tsc', { phase, status: result.status, output });
      return { status: result.status, output };
    };
    const clean = check('kit-only');
    if (clean.status !== 0 || clean.output.trim()) return { ok: false, diff: 'Expected clean kit check: ' + clean.output };

    // Remove the staged link before replacing it so the fixture's original source stays intact.
    const staged = join(overlay.dir, remedy);
    unlinkSync(staged);
    const missing = check('missing-source');
    if (missing.status !== 2 || !['src/platform/win-node-install.ts', 'src/cli/doctor-cli.ts'].every(file =>
      missing.output.split('\n').some(line => line.startsWith(file + '(') && line.includes("TS2307: Cannot find module '../../apps/desktop/src/doctor-remedy.js'")))) {
      return { ok: false, diff: 'Expected TS2307 at both import sites: ' + missing.output };
    }
    writeFileSync(staged, source + '\nconst broken: number = "bad";\n');
    const broken = check('invalid-source');
    if (broken.status !== 2 || !/apps\/desktop\/src\/doctor-remedy\.ts\(\d+,\d+\): error TS2322:/.test(broken.output)) {
      return { ok: false, diff: 'Expected TS2322 in doctor-remedy: ' + broken.output };
    }
    return { ok: true };
  },
}];
