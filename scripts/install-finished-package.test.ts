// ONE-FINISHED-PACKAGE: the real install.sh, on a small checkout of its own, with a real git, a real bun and a home of its own.
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

setDefaultTimeout(120_000);
const repo = join(import.meta.dir, '..'), root = realpathSync(mkdtempSync(join(tmpdir(), 'elanous-test-finished-package-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw Error(r.stderr);
  return r.stdout.trim();
};
const put = (file: string, text: string) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
const screen = (copy: string, commit: string) => {
  put(join(copy, 'apps/pwa/out/index.html'), `<html>screen of ${commit}</html>`); put(join(copy, 'apps/pwa/out/_next/a.js'), 'x');
  put(join(copy, 'apps/pwa/out/elanous-pwa-build.json'), JSON.stringify({ commit }));
};
// The installer asks `gh` whether somebody is logged in; no test calls GitHub.
const bin = join(root, 'bin'); put(join(bin, 'gh'), '#!/bin/sh\nexit 0\n'); chmodSync(join(bin, 'gh'), 0o755);
const install = (copy: string, machine: string, env: Record<string, string>) => {
  const home = join(root, machine), prefix = join(home, 'prefix'); mkdirSync(home, { recursive: true });
  const r = spawnSync('bash', [join(copy, 'scripts/install.sh'), '--prefix', prefix, '--no-modify-path', '--no-bootstrap-bun', '--no-install-deps', '--no-setup', '--yes'],
    { cwd: home, encoding: 'utf8', env: { PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH}`, HOME: home, TMPDIR: root, LANG: 'C', ...env } });
  const current = join(prefix, 'current');
  return { status: r.status, said: r.stdout + r.stderr, current: existsSync(current) ? readlinkSync(current) : null,
    screen: existsSync(join(current, 'node_modules/elanous/apps/pwa/out/index.html')) ? readFileSync(join(current, 'node_modules/elanous/apps/pwa/out/index.html'), 'utf8') : null };
};

test('one machine packs and keeps, another installs that package without a screen of its own, and a wrong package is refused', () => {
  const maker = join(root, 'maker');
  for (const f of ['scripts/install.sh', 'scripts/lib/pack-pwa-output.ts', 'apps/pwa/scripts/publish-static-generation.ts', '.bun-version']) {
    if (existsSync(join(repo, f))) { mkdirSync(dirname(join(maker, f)), { recursive: true }); cpSync(join(repo, f), join(maker, f)); }
  }
  put(join(maker, 'package.json'), JSON.stringify({ name: 'elanous', version: '9.9.9-dev.0', bin: { elanous: 'bin/elanous.mjs' }, files: ['bin/', 'src/', 'apps/pwa/'],
    scripts: { prepack: `bun -e "require('node:fs').writeFileSync('./src/version/packed-revision.json', JSON.stringify({commit: require('node:child_process').execSync('git rev-parse HEAD', {encoding:'utf8'}).trim()}))"` } }));
  put(join(maker, 'bin/elanous.mjs'), '#!/usr/bin/env bun\nconsole.log("elanous 9.9.9-dev.0");\n');
  put(join(maker, 'src/version/keep.ts'), 'export {};\n'); put(join(maker, '.gitignore'), 'apps/pwa/out\nsrc/version/packed-revision.json\n');
  git(root, 'init', '-q', '-b', 'main', maker); git(maker, 'add', '.'); git(maker, 'commit', '-qm', 'one');
  const one = git(maker, 'rev-parse', 'HEAD'), taker = join(root, 'taker'); git(root, 'clone', '-q', maker, taker);
  const keep = join(root, 'kept', `${one}.tgz`);

  // An older screen stays where it is: such a package is not kept, and the install goes on.
  screen(maker, 'f'.repeat(40));
  const old = install(maker, 'hq', { ELANOUS_INSTALL_KEEP_PACKAGE: keep });
  expect([old.status, existsSync(keep)], old.said).toEqual([0, false]);
  screen(maker, one); put(join(root, 'kept', `${'e'.repeat(40)}.tgz`), 'the one before');
  const made = install(maker, 'hq', { ELANOUS_INSTALL_KEEP_PACKAGE: keep });
  expect([made.status, existsSync(keep), existsSync(join(root, 'kept', `${'e'.repeat(40)}.tgz`))], made.said).toEqual([0, true, false]);

  const sum = readFileSync(`${keep}.sha256`, 'utf8').trim(), given = { ELANOUS_INSTALL_PACKAGE: keep, ELANOUS_INSTALL_PACKAGE_SHA256: sum };
  expect(existsSync(join(taker, 'apps/pwa/out'))).toBe(false);
  const took = install(taker, 'mac', given);
  expect([took.status, took.current, took.screen], took.said).toEqual([0, `versions/9.9.9-dev.0-${one.slice(0, 12)}`, `<html>screen of ${one}</html>`]);

  const damaged = install(taker, 'mac', { ...given, ELANOUS_INSTALL_PACKAGE_SHA256: '0'.repeat(64) });
  expect([damaged.status, damaged.current]).toEqual([1, took.current]); expect(damaged.said).toContain('checksum mismatch');
  put(join(taker, 'src/next.ts'), 'export {};\n'); git(taker, 'add', '.'); git(taker, 'commit', '-qm', 'two');
  const other = install(taker, 'mac', given);
  expect([other.status, other.current]).toEqual([1, took.current]); expect(other.said).toContain(`the given package is of commit ${one}`);
});
