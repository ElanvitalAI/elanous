import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { publishPendingRunReports, runReportOutbox, writeRunReport } from './run-report-outbox.js';

test('failed publication stays in outbox and retry publishes each event idempotently', () => {
  const dir = mkdtempSync(join(tmpdir(), 'report-retry-'));
  try {
    const repo = join(dir, 'repo');
    const row = writeRunReport(dir, { endingId: 'b/g#1', source: 'run', phase: 'end', status: 'done' });
    expect(publishPendingRunReports(dir, repo)).toEqual({ published: 0, failed: 1 });
    expect(readdirSync(runReportOutbox(dir))).toEqual([`${row.eventId}.json`]);
    execFileSync('git', ['init', '-q', repo]);
    expect(publishPendingRunReports(dir, repo)).toEqual({ published: 1, failed: 0 });
    expect(publishPendingRunReports(dir, repo)).toEqual({ published: 1, failed: 0 });
    expect(readdirSync(runReportOutbox(dir))).toEqual([`${row.eventId}.json`]);
    expect(execFileSync('git', ['-C', repo, 'for-each-ref', '--format=%(refname)', 'refs/elanous-report/'], { encoding: 'utf8' }).trim()).toBe(`refs/elanous-report/${row.eventId}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
