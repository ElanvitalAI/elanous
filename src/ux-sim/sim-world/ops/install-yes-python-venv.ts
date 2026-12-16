import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { packageFixture } from '../../../../scripts/lib/install-test-package.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INSTALL-YES-PYTHON-VENV',
  title: 'Unattended install repairs and verifies the managed Python environment',
  async run(ctx) {
    const root = ctx.universeRoot;
    const repo = resolve(import.meta.dir, '../../../..');
    mkdirSync(join(root, 'archive'), { recursive: true });
    const archive = packageFixture(join(root, 'archive'), '1.0.0');
    const fakeBin = join(root, 'bin');
    mkdirSync(fakeBin, { recursive: true });
    const bun = join(fakeBin, 'bun');
    writeFileSync(bun, `#!/bin/sh\nif [ "$1" = add ]; then mkdir -p node_modules; tar -xzf "$5" -C node_modules; mv node_modules/package node_modules/elanous; exit $?; fi\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 });
    for (const [name, extra] of [['success', { ELANOUS_INSTALL_TEST_PYTHON_REPAIR: '1' }], ['offline', { ELANOUS_INSTALL_TEST_BOOTSTRAP_PENDING: 'python-env' }]] as const) {
      const home = join(root, name); mkdirSync(home, { recursive: true });
      const prefix = join(home, 'prefix');
      const result = spawnSync('/bin/bash', [join(repo, 'scripts/install.sh'), '--yes', '--no-modify-path', '--no-setup', '--no-bootstrap-bun', '--source', archive, '--prefix', prefix], {
        encoding: 'utf8', timeout: 120000,
        env: { ...process.env, ...extra, HOME: home, BUN_INSTALL: join(home, '.bun'), XDG_CONFIG_HOME: join(home, '.config'), XDG_CACHE_HOME: join(home, '.cache'), PATH: `${fakeBin}:/usr/bin:/bin`, ELANOUS_INSTALL_LANG: 'en', NODE_ENV: 'test' },
      });
      const complete = result.stdout.includes('Setup: prerequisite repairs completed.');
      const installedCli = join(prefix, 'bin', 'elanous');
      const remaining = result.stdout.includes(`Setup: prerequisite repairs remain: python-env — run: ${installedCli} doctor --fix --yes`);
      ctx.recorder.event('install', { name, rc: result.status, complete, remaining });
      if (result.status !== 0 || (name === 'success' ? !complete || remaining || !existsSync(join(home, 'python-repaired')) : complete || !remaining || existsSync(join(home, 'python-repaired')))) {
        return { ok: false, reason: `${name} install mismatch`, diff: `${result.status} ${result.stdout} ${result.stderr}` };
      }
    }
    return { ok: true };
  },
}];
