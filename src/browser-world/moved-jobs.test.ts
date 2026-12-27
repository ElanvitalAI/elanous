import { expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordMovedJob, summarizeMovedJobs } from './moved-jobs.js';

test('groups distinct jobs by reason in order of newest move without leaking page details', () => {
  const root = mkdtempSync(join(tmpdir(), 'browser-moved-'));
  try {
    expect(summarizeMovedJobs(root)).toEqual([]);
    recordMovedJob(root, { jobId: 'one', reason: 'sign-in-unavailable', at: '2026-12-26T10:00:00Z' });
    recordMovedJob(root, { jobId: 'two', reason: 'missing-verb', at: '2026-12-26T11:00:00Z' });
    recordMovedJob(root, { jobId: 'three', reason: 'sign-in-unavailable', at: '2026-12-26T12:00:00Z' });
    recordMovedJob(root, { jobId: 'three', reason: 'sign-in-unavailable', at: '2026-12-26T12:00:00Z' });
    appendFileSync(join(root, 'browser-workers', 'moved-jobs.jsonl'), 'bad record\n');
    expect(summarizeMovedJobs(root)).toEqual([
      { reason: 'sign-in-unavailable', count: 2, newest: '2026-12-26T12:00:00Z' },
      { reason: 'missing-verb', count: 1, newest: '2026-12-26T11:00:00Z' },
    ]);
    expect(() => recordMovedJob(root, { jobId: 'private text', reason: 'missing-verb', at: 'bad' })).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
