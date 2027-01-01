import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DISK_FREE_KB, WORK_DISK_FREE_KB, localDiskFreeMb, localWorkDiskFreeMb } from './capacity.js';
import { resourceProbes } from '../host-readiness/resource-probes.js';
import { probeHost } from './host-probe.js';

test('remote probe collects the work volume and TUI CPU in the same command', () => {
  const root = mkdtempSync(join(tmpdir(), 'work-and-tui-'));
  try {
    const bin = join(root, 'bin'); mkdirSync(bin); mkdirSync(join(root, 'fleet-work'));
    writeFileSync(join(bin, 'df'), `#!/bin/sh\nprintf 'Filesystem blocks used available capacity mount\nwork 20000000 1000 10485760 1%% /work\n'\n`, { mode: 0o755 });
    writeFileSync(join(bin, 'date'), '#!/bin/sh\necho "D|1000"\n', { mode: 0o755 });
    writeFileSync(join(bin, 'ps'), '#!/bin/sh\necho "42 30 00:05 00:10 node elanous.mjs --provider x"\n', { mode: 0o755 });
    const ssh = ((_cmd: string, argv: string[]) => spawnSync('sh', ['-c', argv.at(-1)!], { env: { ...process.env, HOME: root, ELANOUS_STATE_DIR: root, PATH: `${bin}:/usr/bin:/bin` } })) as typeof spawnSync;
    const probe = probeHost('remote-work-and-tui', { ssh, tailnetPresence: () => 'online' });
    expect(probe.diskFreeMb).toBe(10240);
    expect(probe.tuiCpu).toMatchObject([{ pid: 42, cpuSeconds: 5 }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a failed disk command cannot report capacity even after printing a row', () => {
  const root = mkdtempSync(join(tmpdir(), 'failed-disk-'));
  try {
    const bin = join(root, 'bin'); mkdirSync(bin);
    writeFileSync(join(bin, 'df'), `#!/bin/sh\nprintf 'Filesystem blocks used available capacity mount\nwork 200 17 183 8%% /work\n'\nexit 1\n`, { mode: 0o755 });
    const result = spawnSync('sh', ['-c', DISK_FREE_KB], { env: { ...process.env, HOME: root, PATH: `${bin}:/usr/bin:/bin` }, encoding: 'utf8' });
    expect(result.stdout.trim()).toBe('');
    const rootProbe = resourceProbes.find(p => p.includes('root_free_kb='));
    expect(rootProbe).toBeDefined();
    const rootResult = spawnSync('sh', ['-c', rootProbe!], { env: { ...process.env, HOME: root, PATH: `${bin}:/usr/bin:/bin` }, encoding: 'utf8' });
    expect(rootResult.stdout.trim()).toBe('root_free_kb=');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('placement reads the work disk instead of the home disk', () => {
  const home = mkdtempSync(join(tmpdir(), 'work-disk-'));
  try {
    mkdirSync(join(home, 'fleet-work'));
    expect(localDiskFreeMb(home, p => p === home ? 51 * 1024 : 183 * 1024)).toBe(183 * 1024);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('remote disk probe selects the work disk, falls back only when absent, and preserves unknown', () => {
  const root = mkdtempSync(join(tmpdir(), 'remote-work-disk-'));
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  try {
    mkdirSync(home); mkdirSync(bin);
    writeFileSync(join(bin, 'df'), `#!/bin/sh\nprintf 'Filesystem blocks used available capacity mount\n'\ncase "$2" in "$HOME") echo 'home 200 149 51 75% /';; "$HOME/fleet-work") echo 'work 200 17 183 8% /work';; *) exit 1;; esac\n`, { mode: 0o755 });
    const probe = () => spawnSync('sh', ['-c', DISK_FREE_KB], { env: { ...process.env, HOME: home, PATH: `${bin}:/usr/bin:/bin` }, encoding: 'utf8' }).stdout.trim();
    expect(probe()).toBe('51');
    mkdirSync(join(home, 'fleet-work'));
    expect(probe()).toBe('183');
    rmSync(join(home, 'fleet-work'), { recursive: true });
    symlinkSync(join(root, 'missing'), join(home, 'fleet-work'));
    expect(localDiskFreeMb(home)).toBeNull();
    writeFileSync(join(bin, 'df'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    expect(probe()).toBe('');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('exported remote work probe measures the work volume and refuses failed df output', () => {
  const root = mkdtempSync(join(tmpdir(), 'exported-work-probe-'));
  try {
    const home = join(root, 'home'); const bin = join(root, 'bin');
    mkdirSync(home); mkdirSync(bin); mkdirSync(join(home, 'fleet-work'));
    writeFileSync(join(bin, 'df'), `#!/bin/sh\nprintf 'Filesystem blocks used available capacity mount\n'\ncase "$2" in "$HOME") echo 'home 200 149 51 75% /';; "$HOME/fleet-work") echo 'work 200 17 183 8% /work';; *) exit 1;; esac\n`, { mode: 0o755 });
    const probe = () => spawnSync('sh', ['-c', WORK_DISK_FREE_KB], { env: { ...process.env, HOME: home, PATH: `${bin}:/usr/bin:/bin` }, encoding: 'utf8' }).stdout.trim();
    expect(probe()).toBe('183');
    expect(probe()).toBe('183');
    writeFileSync(join(bin, 'df'), `#!/bin/sh\nprintf 'Filesystem blocks used available capacity mount\nwork 200 17 183 8%% /work\n'\nexit 1\n`, { mode: 0o755 });
    expect(probe()).toBe('');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('work volume is chosen over home; missing uses home, broken or unread is unknown', () => {
  const home = mkdtempSync(join(tmpdir(), 'work-volume-'));
  const work = join(home, 'fleet-work');
  try {
    expect(localWorkDiskFreeMb(home, path => path === home ? 51 : 183)).toBe(51);
    mkdirSync(work);
    expect(localWorkDiskFreeMb(home, path => path === home ? 51 : 183)).toBe(183);
    expect(localWorkDiskFreeMb(home, () => 0)).toBe(0);
    expect(localWorkDiskFreeMb(home, () => { throw Error('unreadable'); })).toBeNull();
    expect(localWorkDiskFreeMb(home, () => NaN)).toBeNull();
    rmSync(work, { recursive: true });
    symlinkSync(join(home, 'missing'), work);
    expect(localWorkDiskFreeMb(home, path => { if (path === work) throw Error('unmounted'); return 51; })).toBeNull();
  } finally { rmSync(home, { recursive: true, force: true }); }
});
