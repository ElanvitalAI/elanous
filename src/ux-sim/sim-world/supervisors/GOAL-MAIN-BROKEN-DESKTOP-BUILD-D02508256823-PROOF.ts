import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const id = 'GOAL-MAIN-BROKEN-DESKTOP-BUILD-D02508256823-PROOF';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Clean desktop build reproduces the missing React runtime and succeeds with the repair',
  async run(ctx) {
    const scratch = join(ctx.universeRoot, 'desktop-build-proof');
    const run = (cwd: string, command: string, args: string[]) =>
      spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 180_000 });
    try {
      mkdirSync(scratch, { recursive: true });
      const archive = join(scratch, 'checkout.tar');
      const archived = run(root, 'git', ['archive', '--output', archive, 'HEAD']);
      if (archived.status !== 0) return { ok: false, reason: 'Cannot archive checkout', diff: archived.stderr || String(archived.error) };
      for (const repaired of [false, true]) {
        const dir = join(scratch, repaired ? 'fixed' : 'original');
        mkdirSync(dir, { recursive: true });
        const extract = run(dir, 'tar', ['-xf', archive]);
        if (extract.status !== 0) return { ok: false, reason: 'Cannot extract checkout', diff: extract.stderr || String(extract.error) };
        if (!repaired) {
          for (const file of ['package.json', 'bun.lock', 'src/plugins/core/studio.ts']) {
            const original = run(root, 'git', ['show', `9d37b1998b59a3e7f1934eae0c0546a0e282036f:${file}`]);
            if (original.status !== 0 || !original.stdout) return { ok: false, reason: `Cannot read original ${file}`, diff: original.stderr || String(original.error) };
            writeFileSync(join(dir, file), original.stdout);
          }
        }
        // A scene run has no internet: there the packages come from this checkout, the root's (they hold no React) and the app's own (the pack row
        // names them). A checkout without the app's packages, as where the test beside this file runs, installs them as before.
        const own = ['node_modules', 'apps/desktop/node_modules'];
        if (own.every(at => existsSync(join(root, at)))) for (const at of own) symlinkSync(realpathSync(join(root, at)), join(dir, at), 'dir');
        else for (const args of [['install', '--frozen-lockfile'], ['install', '--frozen-lockfile', '--cwd', 'apps/desktop']]) {
          const install = run(dir, 'bun', args);
          if (install.status !== 0) return { ok: false, reason: `Install failed: ${args.join(' ')}`, diff: install.stderr || String(install.error) };
        }
        const build = run(join(dir, 'apps/desktop'), 'bun', ['run', 'build:main']);
        const output = build.stdout + build.stderr;
        if (repaired ? build.status !== 0 : build.status !== 1 || !output.includes('Could not resolve: "react/jsx-runtime"')) {
          return { ok: false, reason: repaired ? 'Repaired build failed' : 'Original failure did not reproduce', diff: output || String(build.error) };
        }
      }
      return { ok: true };
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  },
}];
