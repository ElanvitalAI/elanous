// JOB-RUN-ATTEMPT-FENCE — a late runner launched for an older attempt never runs the re-dispatched row.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Job } from './index.js';
import { liveDeskStore, liveLaunch, runJobOnce } from './live.js';

const runningRow = (attempt: number): Job => ({
  schema: 1, key: 'fence-job-1', kind: 'no-such-kind-fence', by: 'OP', params: {}, status: 'running', attempt,
  submittedAt: '2026-12-08T00:00:00.000Z', queuedAt: '2026-12-08T00:00:00.000Z', updatedAt: '2026-12-08T00:00:01.000Z',
  host: 'testhost', startedAt: '2026-12-08T00:00:01.000Z',
});

describe('JOB-RUN-ATTEMPT-FENCE', () => {
  test('a runner for attempt 1 leaves the attempt-2 row untouched · the attempt-2 runner acts on it', () => {
    const root = mkdtempSync(join(tmpdir(), 'job-fence-'));
    const store = liveDeskStore(root);
    const row = runningRow(2);
    store.write(row);
    const late = runJobOnce(root, row.key, () => Date.parse('2026-12-08T00:05:00Z'), { expectedAttempt: 1 });
    expect(late).toEqual(row);
    expect(store.read(row.key)).toEqual(row);
    // Same row, matching attempt → the runner proceeds (here: the undeclared kind fails it), so the fence was the only stop.
    const own = runJobOnce(root, row.key, () => Date.parse('2026-12-08T00:05:00Z'), { expectedAttempt: 2 });
    expect(own?.status).toBe('failed');
    expect(own?.result?.why).toContain('not declared');
  });

  test('liveLaunch passes the job attempt to the runner argv', () => {
    const calls: unknown[][] = [];
    const fakeSpawn = ((args: readonly string[], opts: unknown) => {
      calls.push([args, opts]);
      return { pid: 4242, on: () => {}, unref: () => {} };
    }) as never;
    expect(liveLaunch(runningRow(3), fakeSpawn, '/tree/bin/elanous.mjs')).toBe(4242);
    expect(calls[0]![0]).toEqual(['job', 'run', 'fence-job-1', '--attempt', '3']);
    expect(calls[0]![1]).toMatchObject({ bin: '/tree/bin/elanous.mjs' });
  });
});
