// The trigger tick runs from cron (PATH=/usr/bin:/bin · cwd = the installed package · no ELANOUS_STATE_DIR). A node that spawns
// a bare `eln` there reads null and fails every write (release-traffic 11-27 22:21). These tests run the REAL release-traffic
// reader in that environment.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { elnArgv, liveTrafficDeps, runTrafficNode } from '../res-graphs/release-traffic.js';
import { cleanupWindowsOldUpdateFiles, elanousCliArgv, installedBin, prependElanousBinToPath } from './cli-bin.js';
import { effectiveInstanceRoot } from './resolve.js';

const saved = { path: process.env.PATH, cwd: process.cwd(), state: process.env.ELANOUS_STATE_DIR, eln: process.env.ELANOUS_TRAFFIC_ELN, nodeEnv: process.env.NODE_ENV };
afterEach(() => {
  process.env.PATH = saved.path; process.chdir(saved.cwd);
  if (saved.state === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = saved.state;
  if (saved.eln === undefined) delete process.env.ELANOUS_TRAFFIC_ELN; else process.env.ELANOUS_TRAFFIC_ELN = saved.eln;
  if (saved.nodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = saved.nodeEnv;
});
/** cron: PATH without any elanous bin · cwd somewhere that is not the HQ · no state stamp. */
function cronLike(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cron-cwd-'));
  process.env.PATH = '/usr/bin:/bin'; process.chdir(dir); delete process.env.ELANOUS_TRAFFIC_ELN; delete process.env.NODE_ENV; // cron has no NODE_ENV
  return dir;
}

describe('cli-bin — a node never spawns a bare eln (cron PATH)', () => {
  test('the CLI argv is absolute: this runtime\'s bun ⊕ bin/elanous.mjs', () => {
    const argv = elanousCliArgv();
    expect(argv.length).toBe(2);
    expect(argv.every(isAbsolute)).toBe(true);
    expect(argv[1]!.endsWith(join('bin', 'elanous.mjs'))).toBe(true);
    expect(existsSync(argv[1]!)).toBe(true);
    expect(isAbsolute(installedBin('els')) || installedBin('els') === 'els').toBe(true);
  });
  test('release-traffic: with no override its eln is that absolute CLI (not «eln»)', () => {
    cronLike();
    expect(elnArgv()).toEqual(elanousCliArgv());
  });
  test('release-traffic reads a real pregate slot under cron PATH from a non-HQ cwd', () => {
    // one stamped universe for this test and the CLI child it spawns (the child inherits the stamp, not PATH/cwd)
    const stamp = mkdtempSync(join(tmpdir(), 'cron-state-'));
    process.env.ELANOUS_STATE_DIR = stamp;
    writeFileSync(join(stamp, 'config.json'), JSON.stringify({ res: { policy: { pregateSlots: { simhost: 3 } } } }));
    const dir = cronLike();
    const deps = liveTrafficDeps({ live: false, root: dir, stateRoot: dir, seatState: dir });
    expect(deps.getSlots('simhost')).toBe(3);
  });
  test('the node resolves its state root canonically (never cwd) and a fail names it', () => {
    const dir = cronLike(); delete process.env.ELANOUS_STATE_DIR;
    const out = runTrafficNode({ input: { stage: 'shadow', shadowDir: join(dir, 'shadow') } }, {
      root: join(dir, 'shadow'), live: false, now: () => new Date('2026-11-27T13:21:58Z'),
      facts: () => ({}) as never, getSlots: () => null, setSlots: () => false, hostUp: () => true, requestCapacity: () => 'ok', updateAll: () => true, card: () => {}, owner: () => 'OP',
    } as never);
    expect(out.stateRoot).toBe(effectiveInstanceRoot());
    expect(out.stateRoot).not.toBe(dir);
  });
});

describe('cleanupWindowsOldUpdateFiles — installer-owned scope (WIN-UPDATE-FILE-LOCK)', () => {
  test('removes only installer-created bun.exe/shim .old-<pid> backups and preserves unrelated foo.old-123', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-bin-old-scope-'));
    try {
      const bunOld = join(dir, 'bun.exe.old-4242');
      const elanousOld = join(dir, 'elanous.cmd.old-4242');
      const elnOld = join(dir, 'eln.cmd.old-4242');
      const unrelated = join(dir, 'foo.old-123');
      const unrelatedExe = join(dir, 'other.exe.old-999');
      const activeBun = join(dir, 'bun.exe');
      for (const file of [bunOld, elanousOld, elnOld, unrelated, unrelatedExe, activeBun]) {
        writeFileSync(file, 'data');
      }
      const res = cleanupWindowsOldUpdateFiles({ ...process.env, NODE_ENV: 'test' }, {
        platform: 'win32',
        cleanupDirs: [dir],
      });
      expect([...res.removed].sort()).toEqual([bunOld, elanousOld, elnOld].sort());
      expect(res.skipped).toEqual([]);
      expect(existsSync(bunOld)).toBe(false);
      expect(existsSync(elanousOld)).toBe(false);
      expect(existsSync(elnOld)).toBe(false);
      expect(existsSync(unrelated)).toBe(true);
      expect(existsSync(unrelatedExe)).toBe(true);
      expect(existsSync(activeBun)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('honors installer aside manifest, keeps locked entries in manifest, and leaves unlisted files alone', () => {
    const root = mkdtempSync(join(tmpdir(), 'cli-bin-old-manifest-'));
    try {
      const prefix = join(root, 'prefix');
      const binDir = join(prefix, 'bin');
      const bunDir = join(root, 'LocalAppData', 'Elanous', 'runtime', 'bun', '1.4.2');
      mkdirSync(binDir, { recursive: true });
      mkdirSync(bunDir, { recursive: true });

      const lockedBunOld = join(bunDir, 'bun.exe.old-5001');
      const freeShimOld = join(binDir, 'elanous.cmd.old-5001');
      const unlistedBunOld = join(bunDir, 'bun.exe.old-7777');
      const unrelated = join(binDir, 'foo.old-123');
      for (const file of [lockedBunOld, freeShimOld, unlistedBunOld, unrelated]) {
        writeFileSync(file, 'data');
      }
      const manifestPath = join(prefix, 'update-aside-cleanup.json');
      writeFileSync(manifestPath, JSON.stringify({ version: 1, files: [lockedBunOld, freeShimOld, unrelated] }));

      const env = {
        ...process.env,
        NODE_ENV: 'test',
        ELANOUS_INSTALL_PREFIX: prefix,
        ELANOUS_HOME: prefix,
        LOCALAPPDATA: join(root, 'LocalAppData'),
        HOME: root,
      };
      const first = cleanupWindowsOldUpdateFiles(env, {
        platform: 'win32',
        home: root,
        unlink: (target) => {
          if (target === lockedBunOld) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
          rmSync(target);
        },
      });
      expect(first.removed).toEqual([freeShimOld]);
      expect(first.skipped).toEqual([lockedBunOld]);
      expect(existsSync(freeShimOld)).toBe(false);
      expect(existsSync(lockedBunOld)).toBe(true);
      expect(existsSync(unlistedBunOld)).toBe(true);
      expect(existsSync(unrelated)).toBe(true);
      expect(existsSync(manifestPath)).toBe(true);

      // Next startup once the locked file is released removes it and deletes the empty manifest.
      const second = cleanupWindowsOldUpdateFiles(env, { platform: 'win32', home: root });
      expect(second.removed).toEqual([lockedBunOld]);
      expect(second.skipped).toEqual([]);
      expect(existsSync(lockedBunOld)).toBe(false);
      expect(existsSync(manifestPath)).toBe(false);
      expect(existsSync(unrelated)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('manifest in one prefix does not block fallback .old-* cleanup in another prefix without a manifest', () => {
    const root = mkdtempSync(join(tmpdir(), 'cli-bin-old-per-prefix-'));
    try {
      const prefixA = join(root, 'prefix-a');
      const prefixB = join(root, 'prefix-b');
      const binA = join(prefixA, 'bin');
      const binB = join(prefixB, 'bin');
      mkdirSync(binA, { recursive: true });
      mkdirSync(binB, { recursive: true });

      const listedA = join(binA, 'elanous.cmd.old-1001');
      const unlistedA = join(binA, 'eln.cmd.old-1002');
      const fallbackB = join(binB, 'elanous.cmd.old-2001');
      const unrelatedB = join(binB, 'foo.old-123');
      for (const file of [listedA, unlistedA, fallbackB, unrelatedB]) {
        writeFileSync(file, 'data');
      }
      const manifestA = join(prefixA, 'update-aside-cleanup.json');
      writeFileSync(manifestA, JSON.stringify({ version: 1, files: [listedA] }));

      const env = {
        ...process.env,
        NODE_ENV: 'test',
        ELANOUS_INSTALL_PREFIX: prefixA,
        ELANOUS_HOME: prefixB,
        HOME: root,
      };
      const res = cleanupWindowsOldUpdateFiles(env, { platform: 'win32', home: root });
      expect([...res.removed].sort()).toEqual([listedA, fallbackB].sort());
      expect(res.skipped).toEqual([]);
      expect(existsSync(listedA)).toBe(false);
      expect(existsSync(manifestA)).toBe(false);
      expect(existsSync(unlistedA)).toBe(true);
      expect(existsSync(fallbackB)).toBe(false);
      expect(existsSync(unrelatedB)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('right after a first Windows install the service finds its own eln.cmd, which its PATH does not have yet', () => {
    const prefix = mkdtempSync(join(tmpdir(), 'win-own-bin-'));
    try {
      mkdirSync(join(prefix, 'bin'));
      writeFileSync(join(prefix, 'bin', 'eln.cmd'), '');
      const scriptPath = `${prefix}/current/node_modules/elanous/bin/elanous.mjs`.replaceAll('/', '\\');
      const start = (platform: NodeJS.Platform) => {
        const env: NodeJS.ProcessEnv = { HOME: prefix, PATH: '/usr/bin' };
        return prependElanousBinToPath(env, { home: prefix, scriptPath, platform, cleanupDirs: [], manifestPaths: [] }).split(delimiter);
      };
      expect(start('win32').map(dir => dir.replaceAll('\\', '/'))).toContain(join(prefix, 'bin').replaceAll('\\', '/'));
      expect(start('linux')).not.toContain(join(prefix, 'bin'));
    } finally { rmSync(prefix, { recursive: true, force: true }); }
  });
});
