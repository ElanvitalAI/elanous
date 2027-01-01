import { expect, test } from 'bun:test';
import { mergeEndingReports, type EndingReportRow } from './ending-reports.js';
import type { RunReport } from '../../worker/run-report-outbox.js';

const end = (eventId: string, source: RunReport['source'], status: RunReport['status'] = 'done'): RunReport =>
  ({ version: 1, eventId, endingId: 'batch/goal#1', source, phase: 'end', at: '2026-12-27T00:00:00Z', status });

test('repeated delivery merges witnesses and preserves contradictory statuses', () => {
  const rows: EndingReportRow[] = [];
  mergeEndingReports(rows, [end('a', 'run'), end('b', 'batch'), end('a', 'run')]);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.seenBy.sort()).toEqual(['hq', 'run', 'runner']);
  expect(rows[0]!.events).toHaveLength(2);
  mergeEndingReports(rows, [end('c', 'batch', 'failed')]);
  expect(rows[0]!.differences).toEqual([{ eventId: 'c', status: 'failed' }]);
});

test('start and progress do not create endings', () => {
  const rows: EndingReportRow[] = [];
  mergeEndingReports(rows, [{ ...end('a', 'run'), phase: 'start' }, { ...end('b', 'batch'), phase: 'progress' }]);
  expect(rows).toEqual([]);
});
