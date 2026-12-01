import { afterAll, expect, mock, test } from 'bun:test';
import * as childProcess from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The review save path calls liveReviewForecast on every saved review. A PR with no overlap record must not touch git:
// on a blob:none promisor clone `git cat-file -e <missing sha>` lazily fetches from the network (self-review unit tests
// timed out at 60s on it).
const gitCalls: string[][] = [];
mock.module('node:child_process', () => ({
  ...childProcess,
  spawnSync: (cmd: string, args: readonly string[], opts: unknown) => {
    if (cmd === 'git') gitCalls.push([...args]);
    return childProcess.spawnSync(cmd, args as string[], opts as childProcess.SpawnSyncOptions);
  },
}));
const { liveReviewForecast } = await import('./hot-record-live.js');

const stateRoot = mkdtempSync(join(tmpdir(), 'hot-record-live-'));
afterAll(() => rmSync(stateRoot, { recursive: true, force: true }));

test('a PR with no overlap record gets no forecast and runs no git', () => {
  expect(liveReviewForecast(stateRoot, stateRoot, 5502, '0123456789abcdef0123456789abcdef01234567')).toBeNull();
  expect(gitCalls).toEqual([]);
});
