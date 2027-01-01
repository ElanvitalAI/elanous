// PROMISE-KEPT-INSTALL-LEAVES-N — Post-install cleanup retains build in use and previous distinct build safely.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { packageFixture } from '../../../../scripts/lib/install-test-package.js';
import { planVersionPrune } from '../../../cli/self-update.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-INSTALL-LEAVES-N',
    title: 'Post-install cleanup retains build in use and previous distinct build safely',
    async run(ctx) {
      const root = ctx.universeRoot;
      const home = join(root, 'home');
      const prefix = join(root, 'prefix');
      const bins = join(root, 'bin');
      const cache = join(prefix, 'cache');
      const work = join(root, 'work');
      for (const dir of [home, cache, bins, work]) mkdirSync(dir, { recursive: true });
      symlinkSync(process.execPath, join(bins, 'bun'));

      const env = {
        ...process.env,
        HOME: home,
        BUN_INSTALL: join(home, '.bun'),
        BUN_INSTALL_CACHE_DIR: cache,
        ELANOUS_INSTALL_PREFIX: prefix,
        ELANOUS_INSTALL_LANG: 'en',
        PATH: `${bins}:/usr/bin:/bin`,
      };

      const archives = ['1.0.0', '1.0.1', '1.0.2'].map((version) => {
        const dir = join(root, version);
        mkdirSync(dir, { recursive: true });
        return packageFixture(dir, version);
      });
      const digest = (file: string) => createHash('sha512').update(readFileSync(file)).digest('hex');
      const digests = archives.map(digest);
      const cacheEntry = (hash: string) => join(cache, `@T@sha512-${hash.slice(0, 32)}@@@1`);

      // Seed unrecognized, unrelated, and pre-existing foreign cache entries.
      const unknown = join(cache, '@T@unknown@@@1');
      mkdirSync(unknown, { recursive: true });
      writeFileSync(join(unknown, 'package.json'), '{broken');

      const unrelated = join(cache, '@T@unrelated@@@1');
      mkdirSync(unrelated, { recursive: true });
      writeFileSync(join(unrelated, 'package.json'), '{"name":"another-package","version":"1.0.0"}');

      const foreignDir = join(root, 'foreign');
      mkdirSync(foreignDir, { recursive: true });
      const foreignArchive = packageFixture(foreignDir, '0.9.9');
      writeFileSync(join(work, 'package.json'), '{"private":true}\n');
      const foreign = spawnSync(process.execPath, ['add', '--offline', '--no-save', '--ignore-scripts', foreignArchive], {
        cwd: work,
        encoding: 'utf8',
        env,
      });
      if (foreign.status !== 0) return simWorldFailure('foreign cache setup failed', foreign.stderr);

      const installEnv = { ...env };
      delete (installEnv as Partial<typeof installEnv>).BUN_INSTALL_CACHE_DIR;
      const install = (archive: string) =>
        spawnSync(
          'bash',
          [resolve('scripts/install.sh'), '--yes', '--no-modify-path', '--no-setup', '--no-install-deps', '--no-bootstrap-bun', '--source', archive],
          { cwd: root, encoding: 'utf8', env: installEnv },
        );

      for (const archive of archives.slice(0, 2)) {
        const res = install(archive);
        if (res.status !== 0) return simWorldFailure('initial install failed', res.stderr);
      }

      // Active work using 1.0.0 must not be disrupted by later installs/cleanup.
      writeFileSync(join(work, 'package.json'), '{"private":true}\n');
      const add = spawnSync(process.execPath, ['add', '--offline', '--no-save', '--ignore-scripts', archives[0]!], {
        cwd: work,
        encoding: 'utf8',
        env,
      });
      if (add.status !== 0) return simWorldFailure('work folder setup failed', add.stderr);
      writeFileSync(
        join(work, 'work.test.ts'),
        "import { test, expect } from 'bun:test';\ntest('installed package remains available', () => { expect(require('elanous/package.json').version).toBe('1.0.0'); });\n",
      );

      const current = install(archives[2]!);
      if (current.status !== 0) return simWorldFailure('current install failed', current.stderr);

      // Verify retention of current (1.0.2) and previous distinct (1.0.1), and removal of 1.0.0.
      if (!existsSync(cacheEntry(digests[2]!)) || !existsSync(cacheEntry(digests[1]!)) || existsSync(cacheEntry(digests[0]!))) {
        return simWorldFailure('cache retention incorrect', current.stderr);
      }

      // Verify unrecognized, unrelated, and foreign entries are untouched and unrecognized is reported.
      if (!current.stderr.includes(`Unrecognized Bun cache entry retained: ${unknown}`) || !existsSync(join(unknown, 'package.json'))) {
        return simWorldFailure('unknown cache entry not retained and reported', current.stderr);
      }
      if (!existsSync(join(unrelated, 'package.json'))) {
        return simWorldFailure('unrelated cache entry removed', unrelated);
      }
      if (!existsSync(cacheEntry(digest(foreignArchive)))) {
        return simWorldFailure('unowned package cache entry removed', foreignArchive);
      }

      // Reinstalling the same build (1.0.2) keeps previous distinct build (1.0.1) and active work passes.
      const repeat = install(archives[2]!);
      const workTest = spawnSync(process.execPath, ['test', 'work.test.ts'], { cwd: work, encoding: 'utf8', env });
      if (repeat.status !== 0 || workTest.status !== 0) {
        return simWorldFailure('repeat install or active work disrupted', `${repeat.stderr}\n${workTest.stderr}`);
      }
      const history = JSON.parse(readFileSync(join(prefix, 'cache-archive-history.json'), 'utf8'));
      if (history.current !== digests[2] || history.previous !== digests[1]) {
        return simWorldFailure('archive history displaced previous distinct build', JSON.stringify(history));
      }

      // Lock held by another installer fails closed.
      const lock = join(prefix, '.owned-cache-install.lock');
      mkdirSync(lock);
      const busy = install(archives[2]!);
      rmdirSync(lock);
      if (busy.status === 0 || !busy.stderr.includes('private installer cache is busy')) {
        return simWorldFailure('concurrent installer did not fail closed', busy.stderr);
      }

      // Modified owned entry identity is retained and reported rather than deleted.
      const damaged = join(cacheEntry(digests[1]!), 'package.json');
      renameSync(damaged, `${damaged}.saved`);
      writeFileSync(damaged, '{"name":"elanous","version":"1.0.1","replaced":true}');
      const fourthDir = join(root, 'fourth');
      mkdirSync(fourthDir, { recursive: true });
      const fourthArchive = packageFixture(fourthDir, '1.0.3');
      const fourth = install(fourthArchive);
      if (fourth.status !== 0 || !fourth.stderr.includes('entry identity changed') || !existsSync(damaged)) {
        return simWorldFailure('changed owned entry not reported and retained', fourth.stderr);
      }

      // Self-update version prune retains current + daemon build + N recent and refuses unknown daemonSha.
      const vEntries = [
        { name: '0.5.0-aaaaaaaaaaaa', mtimeMs: 100 },
        { name: '0.5.0-bbbbbbbbbbbb', mtimeMs: 200 },
        { name: '0.5.0-cccccccccccc', mtimeMs: 300 },
      ];
      const pruned = planVersionPrune(vEntries, '0.5.0-cccccccccccc', 'bbbbbbbbbbbb', 1);
      if (pruned.removed.join(',') !== '0.5.0-aaaaaaaaaaaa' || !pruned.kept.includes('0.5.0-bbbbbbbbbbbb') || !pruned.kept.includes('0.5.0-cccccccccccc')) {
        return simWorldFailure('version prune did not retain current and daemon build', JSON.stringify(pruned));
      }
      const refused = planVersionPrune(vEntries, '0.5.0-cccccccccccc', '', 1);
      if (refused.removed.length !== 0 || !refused.skipped) {
        return simWorldFailure('version prune did not fail closed on unknown daemon', JSON.stringify(refused));
      }

      // Windows install.ps1 carries matching prefix-private cache cleanup contract.
      const ps1 = readFileSync(resolve('scripts/install.ps1'), 'utf8');
      if (!ps1.includes('cache-archive-history.json') || !ps1.includes('owned-cache-entries.json') || !ps1.includes('.owned-cache-install.lock')) {
        return simWorldFailure('scripts/install.ps1 missing post-install cache cleanup contract', 'install.ps1');
      }

      ctx.recorder.event('promise-kept-install-leaves-n', {
        current: digests[2]!.slice(0, 12),
        previous: digests[1]!.slice(0, 12),
        prunedVersions: pruned.removed.length,
      });
      return { ok: true };
    },
  },
];
