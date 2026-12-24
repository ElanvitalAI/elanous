import { expect, test } from 'bun:test';
import type { GitRunResult, GitRunner } from '../git-fs/retry.js';
import { detectRemoteChange } from './gh-change-detector.js';

const OLD_SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const NEXT_SHA = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

const ok = (stdout: string): GitRunResult => ({ status: 0, stdout, stderr: '' });

function fake(responses: GitRunResult[]): GitRunner {
  return () => {
    const result = responses.shift();
    if (!result) throw new Error('Unexpected command');
    return result;
  };
}

const cases: Array<[string, GitRunResult, string]> = [
  ['empty stderr with exit code', { status: 128, stdout: '', stderr: '' }, 'exit 128'],
  ['whitespace stderr with exit code', { status: 128, stdout: '', stderr: '  \n' }, 'exit 128'],
  ['empty stderr with signal', { status: null, signal: 'SIGTERM', stdout: '', stderr: '' }, 'signal SIGTERM'],
  ['spawn error', { status: null, errorCode: 'ENOENT', stdout: '', stderr: '' }, 'ENOENT'],
  ['stderr with words', { status: 1, stdout: '', stderr: 'remote unavailable' }, 'remote unavailable'],
];

test.each(cases)('ls-remote formats %s', (_label, failure, expectedDetail) => {
  const runner = fake([failure]);
  expect(() => detectRemoteChange('/repo', 'origin', 'refs/heads/main', OLD_SHA, runner)).toThrow(
    `git ls-remote failed: ${expectedDetail}`,
  );
});

test.each(cases)('fetch formats %s', (_label, failure, expectedDetail) => {
  const runner = fake([ok(`${NEXT_SHA}\trefs/heads/main\n`), failure]);
  expect(() => detectRemoteChange('/repo', 'origin', 'refs/heads/main', OLD_SHA, runner)).toThrow(
    `git fetch failed: ${expectedDetail}`,
  );
});
