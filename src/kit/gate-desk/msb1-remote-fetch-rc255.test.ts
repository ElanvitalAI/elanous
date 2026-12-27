import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runOffloadJob } from './live.js';
import { isInfraOutcome } from './index.js';

test('remote slot refusal is recorded as retryable memory wait, not rc255', () => {
  const dir = mkdtempSync(join(tmpdir(), 'remote-mem-'));
  try {
    const job = { schema: 1, key: 'mem', kind: 'offload-run', by: 'test', params: { repo: '.', snapshot: 'a'.repeat(40), cmd: '["tsc"]' }, status: 'running' as const, attempt: 1, submittedAt: '', queuedAt: '', updatedAt: '', host: 'host-a' };
    const result = runOffloadJob(job, {
      stateRoot: dir,
      timeoutMs: 1_000, // 출처: #47985 synchronous test double returns immediately without starting a timer
      runRemote: () => ({
        kind: 'ran', host: 'host-a', rc: 75, commit: 'a'.repeat(40), ms: 1,
        stdout: Buffer.from(''),
        stderr: Buffer.from('TSC_SLOT refused kind=affected owner=pregate:x reason=no-free-slot why="mem available 20 GB − 16 reserve < affected 6 GB" waited=600s\n'),
      }),
    });
    expect(result).toMatchObject({ rc: null, failed: true, why: 'infra remote-mem-wait' });
    if (!('receiptPath' in result) || !result.receiptPath) throw new Error('Missing offload receipt');
    expect(isInfraOutcome({ status: 'failed', result })).toBe(true);
    expect(JSON.parse(readFileSync(result.receiptPath, 'utf8'))).toMatchObject({ rc: null, reason: 'remote-mem-wait' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('only the structured head-move return is retryable, never message text or malformed output', () => {
  const dir = mkdtempSync(join(tmpdir(), 'remote-outcome-'));
  try {
    const job = { schema: 1, key: 'clash', kind: 'offload-run', by: 'land-graph-head-move', params: { repo: '.', snapshot: 'a'.repeat(40), cmd: '["solver"]', head_move: '1' }, status: 'running' as const, attempt: 1, submittedAt: '', queuedAt: '', updatedAt: '', host: 'host-a' };
    const run = (stdout: string, rc: number) => runOffloadJob(job, {
      stateRoot: dir,
      timeoutMs: Number.POSITIVE_INFINITY,
      runRemote: () => ({ kind: 'ran', host: 'host-a', rc, commit: 'a'.repeat(40), ms: 1, stdout: Buffer.from(stdout), stderr: Buffer.from('') }),
    });
    expect(run('{"outcome":"no-brain-road"}\n', 75)).toMatchObject({ rc: null, failed: true, solverOutcome: 'no-brain-road' });
    expect(run('HEAD_MOVE refused reason=no-brain-road', 75)).toMatchObject({ rc: 75 });
    expect(run('{"outcome":"no-brain-road"', 75)).toMatchObject({ rc: 75 });
    expect(run('{"outcome":"unknown"}', 75)).toMatchObject({ rc: 75 });
    expect(run('', 75)).toMatchObject({ rc: 75 });
    expect(run('{"outcome":"no-brain-road"}', 0)).toMatchObject({ rc: 0 });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
