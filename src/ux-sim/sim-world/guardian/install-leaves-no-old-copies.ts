// Partial evidence: unknown tarball entries are retained and named on a real install.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { packageFixture } from '../../../../scripts/lib/install-test-package.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INSTALL-LEAVES-NO-OLD-COPIES', title: 'Unknown cache entries are retained and named',
  async run(ctx) {
    const root = ctx.universeRoot, home = join(root, 'home'), cache = join(root, 'cache');
    const unknown = join(cache, '@T@unknown@@@1');
    mkdirSync(unknown, { recursive: true }); mkdirSync(home, { recursive: true });
    writeFileSync(join(unknown, 'package.json'), '{broken');
    const incomplete = join(cache, '@T@incomplete@@@1');
    mkdirSync(incomplete, { recursive: true });
    writeFileSync(join(incomplete, 'package.json'), JSON.stringify({ name: 'elanous' }));
    const bins = join(root, 'bin'); mkdirSync(bins, { recursive: true });
    symlinkSync(process.execPath, join(bins, 'bun'));
    const archive = packageFixture(root, '1.0.0');
    const run = spawnSync('bash', [resolve('scripts/install.sh'), '--yes', '--no-modify-path', '--no-setup', '--no-install-deps', '--no-bootstrap-bun', '--source', archive], {
      cwd: root, encoding: 'utf8', env: { ...process.env, HOME: home, BUN_INSTALL: join(home, '.bun'), BUN_INSTALL_CACHE_DIR: cache, ELANOUS_INSTALL_PREFIX: join(root, 'prefix'), ELANOUS_INSTALL_LANG: 'en', PATH: `${bins}:/usr/bin:/bin` },
    });
    if (run.status !== 0) return { ok: false, reason: 'install failed', diff: `${run.status}: ${run.stderr}` };
    if (!existsSync(join(unknown, 'package.json'))) return { ok: false, reason: 'unknown entry removed', diff: unknown };
    if (!run.stderr.includes(`Unrecognized Bun cache entry retained: ${unknown}`)) return { ok: false, reason: 'unknown entry not named', diff: run.stderr };
    if (!existsSync(join(incomplete, 'package.json'))) return { ok: false, reason: 'incomplete entry removed', diff: incomplete };
    if (!run.stderr.includes(`Unrecognized Bun cache entry retained: ${incomplete}`)) return { ok: false, reason: 'incomplete entry not named', diff: run.stderr };
    const history = join(root, 'prefix', 'cache-archive-history.json');
    const hash = (file: string) => createHash('sha512').update(readFileSync(file)).digest('hex');
    const first = hash(archive);
    const nextArchive = packageFixture(root, '1.0.1');
    const second = hash(nextArchive);
    const next = spawnSync('bash', [resolve('scripts/install.sh'), '--yes', '--no-modify-path', '--no-setup', '--no-install-deps', '--no-bootstrap-bun', '--source', nextArchive], {
      cwd: root, encoding: 'utf8', env: { ...process.env, HOME: home, BUN_INSTALL: join(home, '.bun'), BUN_INSTALL_CACHE_DIR: cache, ELANOUS_INSTALL_PREFIX: join(root, 'prefix'), ELANOUS_INSTALL_LANG: 'en', PATH: `${bins}:/usr/bin:/bin` },
    });
    if (next.status !== 0) return { ok: false, reason: 'second install failed', diff: next.stderr };
    const observed = JSON.parse(readFileSync(history, 'utf8'));
    if (observed.current !== second || observed.previous !== first) return { ok: false, reason: 'archive history incorrect', diff: JSON.stringify(observed) };
    const repeat = spawnSync('bash', [resolve('scripts/install.sh'), '--yes', '--no-modify-path', '--no-setup', '--no-install-deps', '--no-bootstrap-bun', '--source', nextArchive], {
      cwd: root, encoding: 'utf8', env: { ...process.env, HOME: home, BUN_INSTALL: join(home, '.bun'), BUN_INSTALL_CACHE_DIR: cache, ELANOUS_INSTALL_PREFIX: join(root, 'prefix'), ELANOUS_INSTALL_LANG: 'en', PATH: `${bins}:/usr/bin:/bin` },
    });
    if (repeat.status !== 0 || readFileSync(history, 'utf8') !== JSON.stringify({ current: second, previous: first }) + '\n') return { ok: false, reason: 'repeat lost archive history', diff: repeat.stderr };
    return { ok: true };
  },
}];
