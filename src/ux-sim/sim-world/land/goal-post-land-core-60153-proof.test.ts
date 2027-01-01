import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { isConnectionRefused } from './goal-post-land-core-60153-proof.js';

test('the real company test reports a refused connection when PostgreSQL is unreachable', () => {
  const result = spawnSync('bun', ['test', 'proprietary/members/pg/company.test.ts'], {
    env: { ...process.env, MEMBER_DB_TEST_URL: 'postgres://postgres@127.0.0.1:1/postgres' },
    encoding: 'utf8',
    // 출처: #60241 — focused child must return before the enclosing test timeout.
    timeout: 15_000,
  });
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  expect(isConnectionRefused({ status: result.status, output, error: result.error })).toBe(true);
}, 20_000);

test('an unrelated error, timeout, missing output, or success cannot prove a database connection attempt', () => {
  expect(isConnectionRefused({ status: 1, output: 'unrelated test failure' })).toBe(false);
  expect(isConnectionRefused({ status: null, output: 'ERR_POSTGRES_CONNECTION_REFUSED', error: new Error('timeout') })).toBe(false);
  expect(isConnectionRefused({ status: 1, output: '' })).toBe(false);
  expect(isConnectionRefused({ status: 0, output: 'ERR_POSTGRES_CONNECTION_REFUSED' })).toBe(false);
});
