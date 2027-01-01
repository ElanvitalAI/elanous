import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LEFT, nameLeftWork } from './left-work.js';
import { newKeyLine, snapshotCheckpoint } from './spot-checkpoint.js';

const key = (last: string) => `AKIA${'A'.repeat(15)}${last}`, PREFIX = 'refs/elanous-checkpoint/';
function repo() {
  const root = mkdtempSync(join(tmpdir(), 'left-work-')), dir = join(root, 'r');
  const git = (args: readonly string[], env: Readonly<Record<string, string>> = {}) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } });
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  const commit = (file: string, text: string) => { writeFileSync(join(dir, file), text); git(['add', '-A']); git(['commit', '-qm', file]); return git(['rev-parse', 'HEAD']).trim(); };
  const base = commit('t', `${key('A')}\nold\n`); git(['update-ref', 'refs/remotes/origin/main', base]);
  return { root, dir, git, commit, base, done: () => rmSync(root, { recursive: true, force: true }) };
}

test('a key-like line is news only when that file did not hold it, and a key block or an unread file always is', () => {
  expect(newKeyLine(`  ${key('A')}\n`, [`${key('A')}\n`])).toBe(false);
  expect(newKeyLine(`${key('A')}\n${key('B')}\n`, [`${key('A')}\n`])).toBe(true);
  const block = `-----BEGIN ${'PRIVATE'} KEY-----`;
  expect(newKeyLine(block, [block])).toBe(true);
  expect(newKeyLine('', [''])).toBe(true);
});

test('the copy of a goal keeps a changed file whose key-like line main holds, and leaves out one with a new line', () => {
  const r = repo();
  try {
    writeFileSync(join(r.dir, 't'), `${key('A')}\nnew words\n`); writeFileSync(join(r.dir, 'n'), key('B'));
    const s = snapshotCheckpoint({ goalId: 'G', baseSha: r.base, reason: 'x', refPrefix: PREFIX, git: r.git, tmpIndex: join(r.root, 'index'), neverCopy: ['**/*.pem'], downloads: () => [] });
    expect(r.git(['show', `${s.head}:t`])).toContain('new words');
    expect(r.git(['ls-tree', '--name-only', s.head!]).trim().split('\n')).toEqual(['t']);
  } finally { r.done(); }
});

test('only the last of a row of commits gets a name, and a file that never leaves stays with its history', async () => {
  const r = repo(), policy = { refPrefix: PREFIX, neverCopy: ['**/*.pem'], leftWork: { budgetSec: 60 } };
  try {
    r.git(['checkout', '-qb', 'capsule/a']); r.commit('a', '1'); r.git(['branch', 'inner']); const last = r.commit('a', '2');
    r.git(['checkout', '-qb', 'capsule/b', 'main']); r.commit('k.pem', 'never'); r.git(['rm', '-q', 'k.pem']); const after = r.commit('b', 'goes');
    expect(await nameLeftWork({ repo: r.dir, policy })).toMatchObject({ named: 2, reduced: 1, waiting: 0 });
    expect(r.git(['rev-parse', `${PREFIX}${LEFT}${last.slice(0, 12)}`]).trim()).toBe(last);
    const copy = `${PREFIX}${LEFT}${after.slice(0, 12)}`;
    expect(r.git(['show', `${copy}:b`])).toBe('goes');
    expect(r.git(['rev-parse', `${copy}^`]).trim()).toBe(r.base);
    expect(await nameLeftWork({ repo: r.dir, policy })).toMatchObject({ named: 0, line: '' });
    expect((await nameLeftWork({ repo: join(r.root, 'none'), policy })).line).toContain('named 0');   // it says so and throws nothing
  } finally { r.done(); }
});
