// RUN-ENDING-REPORT-ONE-ID: the body writes its own reports on the server, independently of its batch supervisor.
// Immutable files are never removed here: a later HQ transport may acknowledge them only after durable acceptance.
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type RunReportPhase = 'start' | 'progress' | 'end';
export type RunReportSource = 'run' | 'batch';
export interface RunReport {
  readonly version: 1;
  readonly eventId: string;
  readonly endingId: string;
  readonly source: RunReportSource;
  readonly phase: RunReportPhase;
  readonly at: string;
  readonly status?: 'done' | 'failed';
  /** The last durable checkpoint known when the watcher recorded the ending. */
  readonly checkpoint?: string;
  /** The name of the folder the body works in, said at its start: HQ learned it only from the text of the ending, and a server that was gone said nothing. */
  readonly folder?: string;
}

export const RUN_REPORT_ID_ENV = 'ELANOUS_ENDING_REPORT_ID';
export const RUN_REPORT_ROOT_ENV = 'ELANOUS_ENDING_REPORT_ROOT';
export const runReportOutbox = (root: string): string => join(root, 'spot', 'outbox');

/** Remove only the exact events HQ confirms it has durably recorded. Unknown or malformed IDs are ignored. */
export function acknowledgeRunReports(root: string, accepted: readonly RunReport[]): string[] {
  const removed: string[] = [];
  for (const row of accepted) {
    if (!row || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(row.eventId)) continue;
    const file = join(runReportOutbox(root), `${row.eventId}.json`);
    try {
      const stored = JSON.parse(readFileSync(file, 'utf8')) as RunReport;
      if (JSON.stringify(stored) !== JSON.stringify(row)) continue;
      unlinkSync(file);
      removed.push(row.eventId);
    } catch { /* absent, invalid, or not removable: retain and retry */ }
  }
  return removed;
}

/** Publish one immutable event per ref. Concurrent writers never overwrite one another. */
export function publishRunReport(repo: string, row: RunReport): void {
  if (!/^[0-9a-f-]{36}$/.test(row.eventId)) throw new Error('invalid report event id');
  const git = (args: string[], input?: string): string => {
    const result = spawnSync('git', ['-C', repo, ...args], { input, encoding: 'utf8', env: { ...process.env,
      GIT_AUTHOR_NAME: 'elanous report', GIT_AUTHOR_EMAIL: 'report@localhost',
      GIT_COMMITTER_NAME: 'elanous report', GIT_COMMITTER_EMAIL: 'report@localhost' } });
    if (result.status !== 0) throw new Error(`report git ${args[0]}: ${String(result.stderr).trim()}`);
    return String(result.stdout).trim();
  };
  // Publishing the same event again is safe only if the existing ref has identical content.
  const ref = `refs/elanous-report/${row.eventId}`;
  const existing = spawnSync('git', ['-C', repo, 'show', '-s', '--format=%B', ref], { encoding: 'utf8' });
  if (existing.status === 0) {
    if (existing.stdout.trim() !== JSON.stringify(row)) throw new Error('report event id already names different content');
    return;
  }
  const tree = git(['mktree'], '');
  const commit = git(['commit-tree', tree], `${JSON.stringify(row)}\n`);
  git(['update-ref', ref, commit, '0000000000000000000000000000000000000000']);
}

/** Retry failed publication without deleting any event not yet acknowledged by HQ. */
export function publishPendingRunReports(root: string, repo: string): { published: number; failed: number } {
  const dir = runReportOutbox(root);
  if (!existsSync(dir)) return { published: 0, failed: 0 };
  let published = 0, failed = 0;
  for (const name of readdirSync(dir)) {
    if (!/^[0-9a-f-]{36}\.json$/.test(name)) continue;
    try {
      const row = JSON.parse(readFileSync(join(dir, name), 'utf8')) as RunReport;
      if (`${row.eventId}.json` !== name) throw new Error('report filename mismatch');
      publishRunReport(repo, row);
      published++;
    } catch { failed++; }
  }
  return { published, failed };
}

/** Publish a complete immutable event with an atomic rename; an interrupted write is never mistaken for a report. */
export function writeRunReport(root: string, input: { endingId: string; source: RunReportSource; phase: RunReportPhase; status?: 'done' | 'failed'; checkpoint?: string; folder?: string }): RunReport {
  if (!root || !input.endingId.trim()) throw new Error('run report requires a root and ending id');
  const dir = runReportOutbox(root);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const eventId = randomUUID();
  const row: RunReport = { version: 1, eventId, ...input, at: new Date().toISOString() };
  const temporary = join(dir, `.${eventId}.tmp`), destination = join(dir, `${eventId}.json`);
  let fd: number | undefined;
  try {
    fd = openSync(temporary, 'wx', 0o600);
    writeFileSync(fd, `${JSON.stringify(row)}\n`);
    fsyncSync(fd);
    closeSync(fd); fd = undefined;
    renameSync(temporary, destination);
  } catch (error) {
    if (fd !== undefined) closeSync(fd);
    try { unlinkSync(temporary); } catch { /* no temporary file remains */ }
    throw error;
  }
  // The outbox remains authoritative if the checkout is unavailable. A later publication can retry.
  if (process.env.ELANOUS_ENDING_REPORT_REPO) {
    try { publishPendingRunReports(root, process.env.ELANOUS_ENDING_REPORT_REPO); } catch { /* do not interrupt the work */ }
  }
  return row;
}
