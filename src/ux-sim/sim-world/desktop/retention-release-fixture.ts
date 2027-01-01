// Isolated process: replace only the OS/process and installer boundaries.
import { mock } from 'bun:test';
import * as os from 'node:os';
import { mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
mock.module('node:os', () => ({ ...os, platform: () => 'darwin' }));
const { runReleaseUpdate } = await import('../../../cli/self-update.js');
const root = process.argv[2];
if (!root) throw Error('missing synthetic root');
const versions = join(root, 'versions');
mkdirSync(versions, { recursive: true });
const user = join(root, 'personal-notes.txt');
writeFileSync(user, 'personal data');
const initial = join(versions, 'v0', 'node_modules', 'elanous');
mkdirSync(initial, { recursive: true });
// source: graphs/policies/desktop-update-feed.yaml — deterministic ordering of synthetic releases.
utimesSync(join(versions, 'v0'), new Date(1600000000000), new Date(1600000000000));
writeFileSync(join(root, 'install.json'), JSON.stringify({ version: '0.0.0', versionDir: 'versions/v0' }));
// source: graphs/policies/desktop-update-feed.yaml — five releases.
for (let release = 1; release <= 5; release++) {
  const previous = `v${release - 1}`;
  const current = `v${release}`;
  const packageRoot = join(versions, previous, 'node_modules', 'elanous');
  const result = await runReleaseUpdate({ keep: 2 }, {
    packageRoot,
    serviceHoldDir: join(root, 'config'),
    fetchInstaller: async () => 'synthetic installer',
    os: 'darwin',
    out: { log() {}, error() {} },
    isReleaseRunActive: () => false,
    listRailSafeProcesses: () => ({ status: 1, stdout: '', stderr: '' }),
    kickDocsIndex: () => {},
    kickDoctorUpgrade: () => {},
    run: () => {
      const dir = join(versions, current);
      mkdirSync(join(dir, 'node_modules', 'elanous'), { recursive: true });
      // source: graphs/policies/desktop-update-feed.yaml — deterministic order, not wall time.
      const time = new Date(1600000000000 + release * 100000);
      utimesSync(dir, time, time);
      writeFileSync(join(root, 'install.json'), JSON.stringify({ version: `0.0.${release}`, versionDir: `versions/${current}` }));
      return { status: 0, stderr: '' };
    },
    listPruneProcesses: () => ({ status: 0, stdout: `12345 ${(process.getuid?.() ?? 0) + 1} synthetic\n`, stderr: '' }),
    scanPruneProcess: () => { throw Error('unexpected process scan'); },
  });
  const observed = readdirSync(versions).sort();
  const expected = [previous, current].sort();
  if (result.exitCode !== 0 || result.prune?.skipped || JSON.stringify(observed) !== JSON.stringify(expected) || readFileSync(user, 'utf8') !== 'personal data') {
    throw Error(`release ${release}: ${JSON.stringify({ observed, expected, result })}`);
  }
}
console.log('five version updates retained the current and previous release');
