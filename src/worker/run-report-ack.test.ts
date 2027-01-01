import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acknowledgeRunReports, runReportOutbox, writeRunReport } from './run-report-outbox.js';

test('only a matching acknowledged event is removed', () => {
  const root = mkdtempSync(join(tmpdir(), 'ending-ack-'));
  try {
    const one = writeRunReport(root, { endingId: 'b/g#1', source: 'run', phase: 'end', status: 'done' });
    const two = writeRunReport(root, { endingId: 'b/g#1', source: 'batch', phase: 'end', status: 'failed' });
    const path = (id: string) => join(runReportOutbox(root), `${id}.json`);
    expect(acknowledgeRunReports(root, [{ ...one, status: 'failed' }])).toEqual([]);
    expect(existsSync(path(one.eventId))).toBe(true);
    expect(acknowledgeRunReports(root, [one])).toEqual([one.eventId]);
    expect(existsSync(path(one.eventId))).toBe(false);
    expect(existsSync(path(two.eventId))).toBe(true);
    expect(acknowledgeRunReports(root, [one])).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
