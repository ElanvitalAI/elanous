/**
 * RAIL-RELIABILITY-1210 — the rail's `timeout` TERMs install.sh under load (~80). Before this cell an untrapped TERM
 * killed bash without its EXIT trap: package.json stayed with the prepack hook rewritten to an absolute path (every later
 * rail died on «git diff failed») and a versions/<name>/ holding only package.json stayed behind (12-10 e28527fb6b48).
 *
 * Both scenes run the real scripts/install.sh from this checkout with a PATH `bun` shim that passes every call through
 * to the real bun except the one step it breaks:
 *   1. TERM during `bun pm pack`  → checkout restored (package.json clean · no packed-revision.json) · exit non-zero
 *   2. `bun add` fails            → the version dir this run created is removed · `current` never points at it
 */
import { afterEach, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const repo = join(import.meta.dir, '..');
const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });

function shim(mode: 'term-on-pack' | 'fail-add'): { dir: string; env: Record<string, string> } {
  const dir = mkdtempSync(join(tmpdir(), 'elanous-install-atomic-'));
  made.push(dir);
  const bin = join(dir, 'shim');
  mkdirSync(bin, { recursive: true });
  const realBun = process.execPath;
  // term-on-pack: walk up to the OUTERMOST install.sh process (not the pack subshell) and TERM it (what `timeout` does to the whole group).
  const body = mode === 'term-on-pack'
    ? `if [ "$1" = pm ] && [ "$2" = pack ]; then
  p=$PPID; top=""
  while [ -n "$p" ] && [ "$p" != 1 ]; do
    ps -o command= -p "$p" | grep -q 'scripts/install.sh' && top=$p
    p=$(ps -o ppid= -p "$p" | tr -d ' ')
  done
  [ -n "$top" ] || exit 99
  kill -TERM "$top"; sleep 2; exit 143
fi`
    : `if [ "$1" = add ]; then echo "shim: bun add refused (test)" >&2; exit 1; fi`;
  writeFileSync(join(bin, 'bun'), `#!/bin/bash\n${body}\nexec "${realBun}" "$@"\n`);
  chmodSync(join(bin, 'bun'), 0o755);
  return { dir, env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, ELANOUS_INSTALL_LANG: 'en' } as Record<string, string> };
}

const cleanCheckout = (): string => spawnSync('git', ['-C', repo, 'status', '--porcelain', '--', 'package.json', 'src/version/packed-revision.json'], { encoding: 'utf8' }).stdout.trim();

test('TERM during pack (rail timeout) still restores the checkout — no rewritten prepack, no packed-revision leftover', () => {
  const before = cleanCheckout();
  const { dir, env } = shim('term-on-pack');
  const run = spawnSync('bash', [join(repo, 'scripts/install.sh'), '--prefix', join(dir, 'prefix'),
    '--no-modify-path', '--no-bootstrap-bun', '--no-install-deps', '--no-setup', '--yes'], { cwd: dir, env, encoding: 'utf8', timeout: 120_000 });
  expect(run.status).not.toBe(0);
  expect(existsSync(join(repo, 'src', 'version', 'packed-revision.json'))).toBe(false);
  expect(cleanCheckout()).toBe(before);
  expect(existsSync(join(dir, 'prefix', 'current'))).toBe(false);
}, 180_000);

test('a failed dependency install leaves no half-made version dir and never moves current', () => {
  const { dir, env } = shim('fail-add');
  const prefix = join(dir, 'prefix');
  // a tiny local package (no repo pack): package.json + entry + PWA
  const pkg = join(dir, 'pkg', 'package');
  for (const d of ['bin', 'apps/pwa/out']) mkdirSync(join(pkg, d), { recursive: true });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'elanous', version: '0.0.1-atomic', bin: { elanous: './bin/elanous.mjs' } }));
  writeFileSync(join(pkg, 'bin', 'elanous.mjs'), '// entry\n');
  writeFileSync(join(pkg, 'apps', 'pwa', 'out', 'index.html'), '<html></html>\n');
  const tgz = join(dir, 'elanous.tgz');
  expect(spawnSync('tar', ['-czf', tgz, '-C', join(dir, 'pkg'), 'package']).status).toBe(0);
  const run = spawnSync('bash', [join(repo, 'scripts/install.sh'), '--prefix', prefix, '--source', tgz,
    '--no-modify-path', '--no-bootstrap-bun', '--no-install-deps', '--no-setup', '--yes'], { cwd: dir, env, encoding: 'utf8', timeout: 120_000 });
  expect(run.status).not.toBe(0);
  expect(`${run.stdout}${run.stderr}`).toContain('bun add refused');
  const versions = join(prefix, 'versions');
  expect(existsSync(versions) ? readdirSync(versions) : []).toEqual([]);
  expect(existsSync(join(prefix, 'current'))).toBe(false);
  expect(existsSync(join(repo, 'src', 'version', 'packed-revision.json'))).toBe(false);
}, 180_000);
