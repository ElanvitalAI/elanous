import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const app = import.meta.dir;

test('a frozen app-only install provides the relay dependency for staged repository imports', () => {
  const root = mkdtempSync(join(tmpdir(), 'pwa-dependencies-'));
  try {
    for (const name of ['package.json', 'bun.lock', 'vendor', 'src/components/vault/plugins']) {
      const destination = join(root, name);
      cpSync(resolve(app, name), destination, { recursive: true });
    }
    const install = spawnSync(process.execPath, ['install', '--frozen-lockfile', '--cwd', root], { encoding: 'utf8', timeout: 90_000 }); // 출처: R-LIVE10 isolated install bound
    expect(install.status).toBe(0);
    const resolution = spawnSync(process.execPath, ['-e', "console.log(require.resolve('./node_modules/libsodium-wrappers'))"], { cwd: root, encoding: 'utf8', timeout: 10_000 }); // 출처: R-LIVE10 isolated resolution bound
    expect(resolution.status).toBe(0);
    expect(resolution.stdout).toContain('libsodium-wrappers');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
