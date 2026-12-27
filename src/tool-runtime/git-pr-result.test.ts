import { expect, test } from 'bun:test';
import { dispatchOpenPullRequest } from './git-pr-runtime.js';

test('PR creation does not report success without a valid pull request URL', () => {
  for (const stdout of ['', 'unknown', 'done', 'https://github.com/example/repo/pull/0', 'https://github.com/example/repo/pull/4bad']) {
    expect(() => dispatchOpenPullRequest({ title: 'Fix', body: 'Checks' }, {
      cwd: '/unused', runner: () => ({ stdout, stderr: '', status: 0 }),
    })).toThrow('did not contain a pull request URL');
  }
  expect(dispatchOpenPullRequest({ title: 'Fix', body: 'Checks' }, {
    cwd: '/unused', runner: () => ({ stdout: 'https://github.com/example/external/pull/42\n', stderr: '', status: 0 }),
  })).toMatchObject({ url: 'https://github.com/example/external/pull/42', number: 42 });
});
