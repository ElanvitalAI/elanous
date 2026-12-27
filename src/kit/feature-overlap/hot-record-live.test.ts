import { afterAll, expect, mock, test } from 'bun:test';
import * as childProcess from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The review save path calls liveReviewForecast on every saved review. A PR with no overlap record must not touch git:
// on a blob:none promisor clone `git cat-file -e <missing sha>` lazily fetches from the network (self-review unit tests
// timed out at 60s on it).
const gitCalls: string[][] = [], lazy: string[][] = [];
const realSpawnSync = childProcess.spawnSync;   // kept: after the mock the name would call the mock again
mock.module('node:child_process', () => ({
  ...childProcess,
  spawnSync: (cmd: string, args: readonly string[], opts: unknown) => {
    if (cmd === 'git') gitCalls.push([...args]);
    if (cmd === 'git' && args[0] === 'cat-file' && (opts as childProcess.SpawnSyncOptions).env?.GIT_NO_LAZY_FETCH !== '1') lazy.push([...args]);
    return realSpawnSync(cmd, args as string[], opts as childProcess.SpawnSyncOptions);
  },
}));
const { liveReviewForecast } = await import('./hot-record-live.js');
const { appendHotRow } = await import('./hot-record.js');

const stateRoot = mkdtempSync(join(tmpdir(), 'hot-record-live-'));
afterAll(() => rmSync(stateRoot, { recursive: true, force: true }));

test('a PR with no overlap record gets no forecast and runs no git', () => {
  expect(liveReviewForecast(stateRoot, stateRoot, 5502, '0123456789abcdef0123456789abcdef01234567')).toBeNull();
  expect(gitCalls).toEqual([]);
});

test('another PR whose head is here already is read without a fetch, and one that is not here is fetched', () => {
  const root = mkdtempSync(join(tmpdir(), 'hot-record-fetch-')), work = join(root, 'work'), hq = join(root, 'hq'), state = join(root, 'state');
  const git = (cwd: string, ...args: string[]) => {
    const r = realSpawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-C', cwd, ...args], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  try {
    mkdirSync(work); git(work, 'init', '-q', '-b', 'main');
    const commit = (text: string) => { writeFileSync(join(work, 'hot.ts'), text); git(work, 'add', '.'); git(work, 'commit', '-qm', 'c'); return git(work, 'rev-parse', 'HEAD'); };
    const base = commit('a\nb\nc\nd\ne\nf\n');
    const other = commit('A\nb\nc\nd\ne\nf\n'); git(work, 'update-ref', 'refs/pull/11/head', other);
    git(work, 'checkout', '-q', '--detach', base);
    const mine = commit('a\nb\nc\nd\ne\nF\n'); git(work, 'update-ref', 'refs/pull/12/head', mine);
    git(root, 'clone', '-q', '--no-checkout', work, hq); git(hq, 'fetch', '-q', 'origin', 'refs/pull/12/head', 'refs/pull/11/head');
    for (const [cell, pr] of [['OTHER', 11], ['MINE', 12]] as const) appendHotRow(state, { at: '2026-12-25T00:00:00.000Z', kind: 'actual', cell, pr, files: ['hot.ts'], registry: [] });
    const fetches = () => gitCalls.filter(a => a[0] === 'fetch').length;
    gitCalls.length = 0;
    expect(liveReviewForecast(state, hq, 12, mine)?.forecast).toBe('auto');
    expect(gitCalls.some(a => a[0] === 'ls-remote')).toBe(true);
    expect(fetches()).toBe(0);
    git(work, 'checkout', '-q', '--detach', other);
    const moved = commit('a\nb\nc\nd\ne\nG\n'); git(work, 'update-ref', 'refs/pull/11/head', moved);
    expect(liveReviewForecast(state, hq, 12, mine)?.forecast).toBe('semantic');
    expect(fetches()).toBe(1);
    expect(lazy).toEqual([]);   // on a partial clone the question itself would fetch
    expect(git(hq, 'for-each-ref', 'refs/elanous')).toBe('');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
