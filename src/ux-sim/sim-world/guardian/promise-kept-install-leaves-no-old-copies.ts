// Real Bun tarball cache and installer, isolated from the host shared cache.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { packageFixture } from '../../../../scripts/lib/install-test-package.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-INSTALL-LEAVES-NO-OLD-COPIES',
  title: 'Installation retains two builds without disturbing existing work',
  async run(ctx) {
    const root = ctx.universeRoot, home = join(root, 'home'), prefix = join(root, 'prefix');
    const bins = join(root, 'bin'), cache = join(prefix, 'cache'), work = join(root, 'work');
    for (const dir of [home, cache, bins, work]) mkdirSync(dir, { recursive: true });
    symlinkSync(process.execPath, join(bins, 'bun'));
    const env = { ...process.env, HOME: home, BUN_INSTALL: join(home, '.bun'), BUN_INSTALL_CACHE_DIR: cache,
      ELANOUS_INSTALL_PREFIX: prefix, ELANOUS_INSTALL_LANG: 'en', PATH: `${bins}:/usr/bin:/bin` };
    const archives = ['1.0.0', '1.0.1', '1.0.2'].map(version => {
      const dir = join(root, version); mkdirSync(dir);
      return packageFixture(dir, version);
    });
    const digest = (file: string) => createHash('sha512').update(readFileSync(file)).digest('hex');
    const digests = archives.map(digest);
    const cacheEntry = (hash: string) => join(cache, `@T@sha512-${hash.slice(0, 32)}@@@1`);
    const unknown = join(cache, '@T@unknown@@@1');
    mkdirSync(unknown); writeFileSync(join(unknown, 'package.json'), '{broken');
    const unrelated = join(cache, '@T@unrelated@@@1');
    mkdirSync(unrelated); writeFileSync(join(unrelated, 'package.json'), '{"name":"another-package","version":"1.0.0"}');
    const foreignDir = join(root, 'foreign'); mkdirSync(foreignDir);
    const foreignArchive = packageFixture(foreignDir, '0.9.9');
    writeFileSync(join(work, 'package.json'), '{"private":true}\n');
    const foreign = spawnSync(process.execPath, ['add', '--offline', '--no-save', '--ignore-scripts', foreignArchive], { cwd: work, encoding: 'utf8', env });
    if (foreign.status !== 0) return { ok: false, reason: 'foreign cache setup failed', diff: foreign.stderr };
    const installEnv = { ...env }; delete (installEnv as Partial<typeof installEnv>).BUN_INSTALL_CACHE_DIR;
    const install = (archive: string) => spawnSync('bash', [resolve('scripts/install.sh'), '--yes', '--no-modify-path', '--no-setup', '--no-install-deps', '--no-bootstrap-bun', '--source', archive], { cwd: root, encoding: 'utf8', env: installEnv });
    for (const archive of archives.slice(0, 2)) {
      const result = install(archive);
      if (result.status !== 0) return { ok: false, reason: 'initial install failed', diff: result.stderr };
    }
    writeFileSync(join(work, 'package.json'), '{"private":true}\n');
    const add = spawnSync(process.execPath, ['add', '--offline', '--no-save', '--ignore-scripts', archives[0]!], { cwd: work, encoding: 'utf8', env });
    if (add.status !== 0) return { ok: false, reason: 'work folder setup failed', diff: add.stderr };
    writeFileSync(join(work, 'work.test.ts'), "import { test, expect } from 'bun:test';\ntest('installed package remains available', () => { expect(require('elanous/package.json').version).toBe('1.0.0'); });\n");
    const current = install(archives[2]!);
    if (current.status !== 0) return { ok: false, reason: 'current install failed', diff: current.stderr };
    if (!current.stderr.includes(`Unrecognized Bun cache entry retained: ${unknown}`) || !existsSync(join(unknown, 'package.json'))) return { ok: false, reason: 'unknown cache entry not retained and reported', diff: current.stderr };
    if (!existsSync(join(unrelated, 'package.json'))) return { ok: false, reason: 'unrelated cache entry removed', diff: unrelated };
    if (!existsSync(cacheEntry(digests[2]!)) || !existsSync(cacheEntry(digests[1]!)) || existsSync(cacheEntry(digests[0]!))) return { ok: false, reason: 'cache retention incorrect', diff: current.stderr };
    if (!existsSync(cacheEntry(digest(foreignArchive)))) return { ok: false, reason: 'unowned package cache entry removed', diff: foreignArchive };
    const repeat = install(archives[2]!);
    const test = spawnSync(process.execPath, ['test', 'work.test.ts'], { cwd: work, encoding: 'utf8', env });
    if (repeat.status !== 0 || test.status !== 0) return { ok: false, reason: 'subsequent install or work folder test failed', diff: repeat.stderr + test.stderr };
    const history = JSON.parse(readFileSync(join(prefix, 'cache-archive-history.json'), 'utf8'));
    if (history.current !== digests[2] || history.previous !== digests[1] || !current.stderr.includes(`Unrecognized Bun cache entry retained: ${unknown}`) || !existsSync(join(unknown, 'package.json'))) return { ok: false, reason: 'archive history or unknown entry incorrect', diff: JSON.stringify(history) };
    if (!existsSync(cacheEntry(digests[2]!)) || !existsSync(cacheEntry(digests[1]!))) return { ok: false, reason: 'current or previous cache copy missing', diff: JSON.stringify(digests) };
    if (existsSync(cacheEntry(digests[0]!))) return { ok: false, reason: 'old cache entry retained', diff: current.stderr };
    const lock = join(prefix, '.owned-cache-install.lock');
    mkdirSync(lock);
    const busy = install(archives[2]!);
    if (busy.status === 0 || !busy.stderr.includes('private installer cache is busy')) return { ok: false, reason: 'concurrent installer did not fail closed', diff: busy.stderr };
    rmdirSync(lock);
    const damaged = join(cacheEntry(digests[1]!), 'package.json');
    renameSync(damaged, `${damaged}.saved`);
    writeFileSync(damaged, '{"name":"elanous","version":"1.0.1","replaced":true}');
    const fourthDir = join(root, 'fourth'); mkdirSync(fourthDir);
    const fourthArchive = packageFixture(fourthDir, '1.0.3');
    const fourth = install(fourthArchive);
    if (fourth.status !== 0 || !fourth.stderr.includes('entry identity changed') || !existsSync(damaged)) return { ok: false, reason: 'changed owned entry not reported and retained', diff: fourth.stderr };
    renameSync(damaged, `${damaged}.replaced`);
    const unreadable = install(fourthArchive);
    if (unreadable.status !== 0 || !unreadable.stderr.includes('Could not remove owned cache entry') || !unreadable.stderr.includes('ENOENT') || !existsSync(cacheEntry(digests[1]!)) || !existsSync(join(unknown, 'package.json'))) return { ok: false, reason: 'unreadable or unknown entry not reported and retained', diff: unreadable.stderr };
    if (!existsSync(cacheEntry(digest(fourthArchive))) || !existsSync(cacheEntry(digests[2]!))) return { ok: false, reason: 'failure disrupted current or previous', diff: unreadable.stderr };
    const fifthDir = join(root, 'fifth'); mkdirSync(fifthDir);
    const fifthArchive = packageFixture(fifthDir, '1.0.4');
    const fifth = install(fifthArchive);
    if (fifth.status !== 0 || !fifth.stderr.includes('Could not remove owned cache entry') || !existsSync(cacheEntry(digests[1]!))) return { ok: false, reason: 'failed entry was not retained and reported', diff: fifth.stderr };
    if (existsSync(cacheEntry(digests[2]!))) return { ok: false, reason: 'failed entry blocked other cleanup', diff: fifth.stderr };
    if (!existsSync(cacheEntry(digest(fifthArchive))) || !existsSync(cacheEntry(digest(fourthArchive)))) return { ok: false, reason: 'later current or previous missing', diff: fifth.stderr };
    // Root bypasses directory permissions, so only an unprivileged run can exercise removal failure this way.
    if (process.getuid?.() !== 0) {
      const lockedEntry = cacheEntry(digest(fourthArchive));
      const sixthDir = join(root, 'sixth'); mkdirSync(sixthDir);
      const sixthArchive = packageFixture(sixthDir, '1.0.5');
      chmodSync(lockedEntry, 0o555);
      try {
        const sixth = install(sixthArchive);
        if (sixth.status !== 0 || !sixth.stderr.includes(`Could not remove owned cache entry ${lockedEntry}`) || !existsSync(lockedEntry)) return { ok: false, reason: 'unremovable owned entry not reported and retained', diff: sixth.stderr };
      } finally { chmodSync(lockedEntry, 0o755); }
      const retried = install(sixthArchive);
      if (retried.status !== 0 || existsSync(lockedEntry)) return { ok: false, reason: 'failed removal was not retried', diff: retried.stderr };
    }
    return { ok: true };
  },
}];
