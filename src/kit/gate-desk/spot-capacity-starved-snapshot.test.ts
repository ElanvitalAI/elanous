import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCapacityPolicy, planScale } from './capacity.js';
import { submit, type Job } from './index.js';
import { prFactsJobInput } from '../pr-facts/envelope.js';
import { jobKindsPath, liveDeskStore, loadJobKinds, runJobOnce, runPrFactsJob } from './live.js';

const kinds = loadJobKinds();
const now = Date.parse('2026-12-13T16:55:00Z');
const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
const params = { pr: '42', head: 'a'.repeat(40), old: 'none', policyHash: 'd'.repeat(64), build: 'b'.repeat(40), main: 'c'.repeat(40) };
const legacy = createHash('sha256').update(JSON.stringify([params.policyHash, params.main])).digest('hex');
const queued: Job = { schema: 1, key: 'sample', kind: 'pr-facts', by: 'OP', params, status: 'queued', attempt: 0,
  submittedAt: at(-9), queuedAt: at(-9), updatedAt: at(-9) };

test('15 completed one-minute PR facts runs count as 1.5 running slots without supplying free room', () => {
  const policy = parseCapacityPolicy(readFileSync(jobKindsPath(), 'utf8'));
  const jobs: Job[] = [
    ...Array.from({ length: 15 }, (_, pr) => ({ ...queued, key: `done-${pr}`, status: 'done' as const, startedAt: at(-2), endedAt: at(-1) })),
    ...Array.from({ length: 30 }, (_, pr) => ({ ...queued, key: `queued-${pr}` })),
  ];
  const demand = planScale({ jobs, kinds, policy, room: {}, rows: [], state: { lanes: {} }, nowMs: now }).lanes.find(l => l.lane === 'test-run');
  expect(demand).toMatchObject({ queued: 30, running: 1.5, needSlots: 30 });
});

test('legacy PR facts token is resubmitted under current identity without a failed row', () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-capacity-pr-facts-'));
  try {
    const store = liveDeskStore(root);
    const { job } = submit(store, kinds, { kind: 'pr-facts', by: 'OP', params: { ...params, policy: legacy } }, now - 60_000);
    store.write({ ...job, status: 'running', host: 'host-a', attempt: 1, startedAt: at(0) });
    expect(runJobOnce(root, job.key, () => now)?.status).toBe('cancelled');
    expect(store.list().filter(row => row.status === 'failed')).toHaveLength(0);
    const replacements = store.list().filter(row => row.status === 'queued');
    expect(replacements).toHaveLength(1);
    expect(prFactsJobInput(replacements[0]!.params)).toMatchObject({
      pr: 42, head: 'a'.repeat(40), old: null, main: 'c'.repeat(40),
    });
    expect(replacements[0]!.params.build).not.toBe(params.build);
    expect(runJobOnce(root, job.key, () => now)?.status).toBe('cancelled');
    expect(store.list()).toHaveLength(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('missing host, missing PR and unrelated token mismatches retain the invalid-input reason', () => {
  const valid = { ...params, policy: legacy };
  for (const job of [
    { ...queued, params: valid },
    { ...queued, params: { ...valid, pr: '' }, host: 'host-a' },
    { ...queued, params: { ...valid, policy: 'invalid' }, host: 'host-a' },
  ]) {
    expect(runPrFactsJob(job, () => { throw new Error('unexpected remote call'); })).toEqual({
      rc: null, why: 'Invalid PR facts job inputs or missing host', failed: true,
    });
  }
});
