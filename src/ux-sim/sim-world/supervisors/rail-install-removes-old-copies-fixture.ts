// Runs in its own Bun process: the OS boundary is synthetic, not the update implementation.
import { mock } from 'bun:test';
import * as os from 'node:os';
import { mkdirSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
mock.module('node:os', () => ({ ...os, platform: () => 'darwin' }));
const { runReleaseUpdate } = await import('../../../cli/self-update.js');
const [root, mode] = process.argv.slice(2);
if (!root || !['regular', 'blind', 'rollback'].includes(mode ?? '')) throw new Error('fixture arguments');
const versions = join(root, 'versions');
const names = ['old-a', 'old-b', 'held', 'previous', 'young', 'current'];
for (const [i, name] of names.entries()) {
  const dir = join(versions, name);
  mkdirSync(dir, { recursive: true });
  utimesSync(dir, new Date(1_600_000_000_000 + i * 100_000), new Date(1_600_000_000_000 + i * 100_000));
}
const packageRoot = join(versions, 'previous', 'node_modules', 'elanous');
mkdirSync(packageRoot, { recursive: true });
utimesSync(join(versions, 'previous'), new Date(1_600_000_300_000), new Date(1_600_000_300_000));
writeFileSync(join(root, 'install.json'), JSON.stringify({ version: '0.1.0', versionDir: 'versions/previous' }));
const result = await runReleaseUpdate({ keep: 2 }, {
  packageRoot,
  serviceHoldDir: join(root, 'config'),
  fetchInstaller: async () => 'synthetic installer',
  os: 'darwin',
  out: { log() {}, error() {} },
  isReleaseRunActive: () => false,
  listRailSafeProcesses: () => ({ status: 1, stdout: '', stderr: '' }),
  run: () => {
    if (mode === 'rollback') return { status: 1, stderr: 'synthetic rollback' };
    writeFileSync(join(root, 'install.json'), JSON.stringify({ version: '0.2.0', versionDir: 'versions/current' }));
    return { status: 0, stderr: '' };
  },
  listPruneProcesses: () => mode === 'blind'
    ? { status: 1, stdout: '', stderr: 'unreadable process list' }
    : { status: 0, stdout: `12345 ${(process.getuid?.() ?? 0) + 1} ${join(versions, 'held')}/bin/elanous\n`, stderr: '' },
  scanPruneProcess: () => { throw new Error('unexpected own-UID process scan'); },
});
console.log(JSON.stringify({ exitCode: result.exitCode, removed: [...(result.prune?.removed ?? [])].sort(), remaining: readdirSync(versions).filter(name => !name.startsWith('.')).sort() }));
