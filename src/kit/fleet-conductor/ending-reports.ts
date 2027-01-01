import type { RunReport } from '../../worker/run-report-outbox.js';

/** One ending, regardless of how many times the same immutable event is delivered. */
import { createHash } from 'node:crypto';

export interface EndingReportRow {
  endingId: string;
  seenBy: ('run' | 'runner' | 'hq')[];
  events: RunReport[];
  differences: { eventId: string; status: RunReport['status'] }[];
}

/** A watcher is the durable witness when the body disappeared before it could write its end event. */
export function watcherEndingReport(endingId: string, checkpoint: string | null, at: Date): RunReport {
  const digest = createHash('sha256').update(`watcher\0${endingId}\0${checkpoint ?? ''}`).digest('hex');
  const eventId = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
  return { version: 1, eventId, endingId, source: 'run', phase: 'end', status: 'failed', at: at.toISOString(), ...(checkpoint ? { checkpoint } : {}) };
}

/** Merge only complete ending events. Start and progress are not endings. */
export function mergeEndingReports(rows: EndingReportRow[], reports: readonly RunReport[]): void {
  for (const report of reports) {
    if (report.version !== 1 || report.phase !== 'end' || !report.eventId || !report.endingId ||
        (report.source !== 'run' && report.source !== 'batch') ||
        (report.status !== 'done' && report.status !== 'failed')) continue;
    let row = rows.find(item => item.endingId === report.endingId);
    if (!row) {
      row = { endingId: report.endingId, seenBy: [], events: [], differences: [] };
      rows.push(row);
    }
    const witness = report.source === 'batch' ? 'runner' : 'run';
    if (!row.seenBy.includes(witness)) row.seenBy.push(witness);
    if (!row.seenBy.includes('hq')) row.seenBy.push('hq');
    const sameId = row.events.find(event => event.eventId === report.eventId);
    if (sameId) {
      if (JSON.stringify(sameId) !== JSON.stringify(report) && !row.differences.some(item => item.eventId === report.eventId && item.status === report.status))
        row.differences.push({ eventId: report.eventId, status: report.status });
      continue;
    }
    if (row.events.length && row.events[0]!.status !== report.status)
      row.differences.push({ eventId: report.eventId, status: report.status });
    row.events.push(report);
  }
}
