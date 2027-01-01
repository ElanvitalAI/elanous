import { afterAll, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bring, bringAsync, bringsNothing } from './index.js';

const root = mkdtempSync(join(tmpdir(), 'git-bring-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const env = { ...process.env, GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@x', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@x' };
const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const work = join(root, 'work'), remote = join(root, 'remote.git'), log = join(root, 'calls'), bin = join(root, 'bin');

/** An ordinary clone writes to a store without the files, as headquarters does. */
execFileSync('git', ['init', '-q', '-b', 'main', work]);
const commit = (text: string) => { writeFileSync(join(work, 'f'), text); git(work, 'add', 'f'); git(work, 'commit', '-q', '-m', text.trim()); return git(work, 'rev-parse', 'HEAD'); };
const first = commit('one\n');
execFileSync('git', ['clone', '-q', '--bare', work, remote]);
git(remote, 'config', 'uploadpack.allowFilter', 'true'); git(remote, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
const hq = join(root, 'hq.git');
execFileSync('git', ['clone', '-q', '--bare', '--filter=blob:none', `file://${remote}`, hq]);
const push = (ref: string) => git(work, 'push', '-q', '-f', remote, `HEAD:${ref}`);

/** Every git the code starts, with its arguments. */
const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
execFileSync('mkdir', ['-p', bin]);
writeFileSync(join(bin, 'git'), `#!/bin/sh\nprintf '%s\\n' "$3" >> '${log}'\nexec '${real}' "$@"\n`); chmodSync(join(bin, 'git'), 0o755);
const counted = { ...env, PATH: `${bin}:${process.env.PATH}` };
const calls = () => { const said = readFileSync(log, 'utf8').trim().split('\n'); writeFileSync(log, ''); return said; };
writeFileSync(log, '');

const second = commit('two\n');
push('refs/pull/7/head');

test('a commit that is not here is fetched once and the ref is set', async () => {
  const got = await bringAsync(hq, 'origin', ['+refs/pull/7/head:refs/mine/7', 'refs/pull/99/head'], 60_000, counted);
  expect([...got!]).toEqual([['refs/pull/7/head', second]]);
  expect(git(hq, 'rev-parse', 'refs/mine/7')).toBe(second);
  expect(calls().filter(c => c === 'fetch')).toHaveLength(1);
});

test('a commit that is here is never fetched again, so git has nothing to walk', () => {
  git(hq, 'update-ref', '-d', 'refs/mine/7');   // made here, held by no ref
  expect(bring(hq, 'origin', ['+refs/pull/7/head:refs/mine/7'], 60_000, counted)?.get('refs/pull/7/head')).toBe(second);
  expect(git(hq, 'rev-parse', 'refs/mine/7')).toBe(second);
  expect(calls()).not.toContain('fetch');
  expect(bring(hq, 'origin', ['+refs/pull/7/head:refs/mine/7'], 60_000, counted)?.size).toBe(1);
  expect(calls()).toEqual(['for-each-ref', 'ls-remote', 'cat-file']);
});

test('a fetch that names only commits that are here is known to bring nothing', () => {
  const absent = 'a'.repeat(first.length), ask = (...names: string[]) => bringsNothing(hq, ['fetch', '-q', '--no-tags', 'origin', ...names], 60_000, counted);
  expect([ask(first), ask(first, second), ask(first, absent), ask('main'), ask(first, 'main'), ask()]).toEqual([true, true, false, false, false, false]);
  expect(bringsNothing(hq, ['merge-base', first, second], 60_000, counted)).toBe(false);
  expect(calls()).not.toContain('fetch');
});

test('without a plus a ref only moves forwards', () => {
  git(work, 'reset', '-q', '--hard', first); push('refs/pull/7/head');
  expect(bring(hq, 'origin', ['refs/pull/7/head:refs/mine/7'], 60_000, env)).toBeNull();
  expect(git(hq, 'rev-parse', 'refs/mine/7')).toBe(second);
  expect(bring(hq, 'origin', ['+refs/pull/7/head:refs/mine/7'], 60_000, env)?.size).toBe(1);
  expect(git(hq, 'rev-parse', 'refs/mine/7')).toBe(first);
});

test('a remote that does not answer sets nothing', async () => {
  const before = git(hq, 'for-each-ref');
  expect(await bringAsync(hq, join(root, 'nowhere'), ['+refs/pull/7/head:refs/mine/8'], 60_000, env)).toBeNull();
  expect(bring(hq, 'origin', ['+refs/pull/7/head:refs/mine/8'], 0, env)).toBeNull();
  expect(git(hq, 'for-each-ref')).toBe(before);
});
