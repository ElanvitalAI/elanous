import { expect, test } from 'bun:test';
import { detectRemoteChange } from './gh-change-detector.js';
import { setGitCommandRunnerForTesting } from '../git-fs/runner.js';
import type { GitRunResult, GitRunner } from '../git-fs/retry.js';

const old = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const next = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const moved = 'cccccccccccccccccccccccccccccccccccccccc';
const ok = (stdout: string): GitRunResult => ({ status: 0, stdout, stderr: '' });
const bad = (stderr: string): GitRunResult => ({ status: 1, stdout: '', stderr });
function fake(responses: GitRunResult[]) {
  const calls: string[][] = [];
  const runner: GitRunner = args => { calls.push(args); const result = responses.shift(); if (!result) throw new Error('Unexpected command'); return result; };
  return { calls, runner };
}

test('probes the exact remote ref and runs no fetch or gh when its SHA is unchanged', () => {
  const { calls, runner } = fake([ok(`${next}\trefs/heads/not-main\n${old}\trefs/heads/main\n`)]);
  expect(detectRemoteChange('/repo', 'origin', 'refs/heads/main', old, runner)).toEqual({ changed: false, sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
  expect(calls).toEqual([['ls-remote', '--refs', '--', 'origin', 'refs/heads/main']]);
});

test('fetches only the requested ref and returns the fetched tip if it moved', () => {
  const { calls, runner } = fake([ok(`${next}\trefs/heads/main\n`), ok(`* 0000000000000000000000000000000000000000 ${moved} FETCH_HEAD\n`)]);
  expect(detectRemoteChange('/repo', 'origin', 'refs/heads/main', old, runner)).toEqual({ changed: true, sha: 'cccccccccccccccccccccccccccccccccccccccc' });
  expect(calls).toEqual([
    ['ls-remote', '--refs', '--', 'origin', 'refs/heads/main'],
    ['fetch', '--porcelain', '--verbose', '--no-tags', '--no-recurse-submodules', '--', 'origin', 'refs/heads/main'],
  ]);
});

test('reports unchanged when the remote reverts before fetch', () => {
  const { calls, runner } = fake([ok(`${next}\trefs/heads/main\n`), ok(`  ${next} ${old} refs/remotes/origin/main\n`)]);
  expect(detectRemoteChange('/repo', 'origin', 'refs/heads/main', old.toUpperCase(), runner)).toEqual({ changed: false, sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
  expect(calls).toEqual([
    ['ls-remote', '--refs', '--', 'origin', 'refs/heads/main'],
    ['fetch', '--porcelain', '--verbose', '--no-tags', '--no-recurse-submodules', '--', 'origin', 'refs/heads/main'],
  ]);
});

test('reports unchanged when the tracking ref is already at the reverted tip', () => {
  const { calls, runner } = fake([ok(`${next}\trefs/heads/main\n`), ok(`= ${old} ${old} refs/remotes/origin/main\n`)]);
  expect(detectRemoteChange('/repo', 'origin', 'refs/heads/main', old, runner)).toEqual({ changed: false, sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
  expect(calls).toEqual([
    ['ls-remote', '--refs', '--', 'origin', 'refs/heads/main'],
    ['fetch', '--porcelain', '--verbose', '--no-tags', '--no-recurse-submodules', '--', 'origin', 'refs/heads/main'],
  ]);
});

test('returns the fetched tip when origin maps the branch to a remote-tracking ref', () => {
  const { calls, runner } = fake([ok(`${next}\trefs/heads/main\n`), ok(`  ${old} ${moved} refs/remotes/origin/main\n`)]);
  expect(detectRemoteChange('/repo', 'origin', 'refs/heads/main', old, runner)).toEqual({ changed: true, sha: 'cccccccccccccccccccccccccccccccccccccccc' });
  expect(calls).toEqual([
    ['ls-remote', '--refs', '--', 'origin', 'refs/heads/main'],
    ['fetch', '--porcelain', '--verbose', '--no-tags', '--no-recurse-submodules', '--', 'origin', 'refs/heads/main'],
  ]);
});

test.each([
  ['missing ref', ok(`${next}\trefs/heads/other\n`), 'Remote ref missing or ambiguous'],
  ['malformed response', ok('not a valid row\n'), 'Invalid git ls-remote response'],
  ['invalid sha', ok('abc\trefs/heads/main\n'), 'Invalid git ls-remote response'],
  ['duplicate ref', ok(`${next}\trefs/heads/main\n${old}\trefs/heads/main\n`), 'Remote ref missing or ambiguous'],
  ['lookup failure', bad('remote unavailable'), 'git ls-remote failed'],
])('%s fails without fetching', (_name, response, message) => {
  const { calls, runner } = fake([response]);
  expect(() => detectRemoteChange('/repo', 'origin', 'refs/heads/main', old, runner)).toThrow(message);
  expect(calls).toEqual([['ls-remote', '--refs', '--', 'origin', 'refs/heads/main']]);
});

test.each([
  ['fetch failure', bad('remote unavailable'), 'git fetch failed'],
  ['malformed fetch output', ok(''), 'Invalid git fetch response'],
])('%s is not reported as unchanged', (_name, response, message) => {
  const { calls, runner } = fake([ok(`${next}\trefs/heads/main\n`), response]);
  expect(() => detectRemoteChange('/repo', 'origin', 'refs/heads/main', old, runner)).toThrow(message);
  expect(calls).toEqual([['ls-remote', '--refs', '--', 'origin', 'refs/heads/main'], ['fetch', '--porcelain', '--verbose', '--no-tags', '--no-recurse-submodules', '--', 'origin', 'refs/heads/main']]);
});

test('uses the repository runner and cwd', () => {
  const calls: unknown[] = [];
  setGitCommandRunnerForTesting((cwd, args) => { calls.push([cwd, args]); return ok(`${old}\trefs/heads/main\n`); });
  try {
    expect(detectRemoteChange('/repo', 'origin', 'refs/heads/main', old)).toEqual({ changed: false, sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
    expect(calls).toEqual([['/repo', ['ls-remote', '--refs', '--', 'origin', 'refs/heads/main']]]);
  } finally { setGitCommandRunnerForTesting(undefined); }
});
