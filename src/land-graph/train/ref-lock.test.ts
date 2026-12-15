import { expect, test } from 'bun:test';
import { isOriginMainRefLock } from './live.js';

test('only the origin/main compare-and-swap ref lock race is retryable', () => {
  expect(isOriginMainRefLock("error: cannot lock ref 'refs/remotes/origin/main': is at 123abc but expected 456def")).toBe(true);
  expect(isOriginMainRefLock("error: cannot lock ref 'refs/remotes/origin/other': is at 123abc but expected 456def")).toBe(false);
  expect(isOriginMainRefLock("error: cannot lock ref 'refs/remotes/origin/main': permission denied")).toBe(false);
  expect(isOriginMainRefLock('CONFLICT (content): Merge conflict')).toBe(false);
  expect(isOriginMainRefLock('STOP preflight rc=1')).toBe(false);
});
