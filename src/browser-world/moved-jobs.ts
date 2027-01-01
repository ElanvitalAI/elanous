import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import computerUsePolicy from '../../graphs/policies/computer-use.yaml';

export type MoveReason = 'sign-in-unavailable' | 'missing-verb' | 'permission-missing' | 'no-readable-parts';
export interface MovedJob { jobId: string; reason: MoveReason; at: string }
const reasons = new Set<string>(['sign-in-unavailable', ...computerUsePolicy.aside_app_continuation.reasons]);
const movedPath = (root: string) => join(root, 'browser-workers', 'moved-jobs.jsonl');

export function recordMovedJob(root: string, row: MovedJob): void {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(row.jobId) || !reasons.has(row.reason) || !Number.isFinite(Date.parse(row.at))) {
    throw new Error('Invalid moved browser job');
  }
  mkdirSync(join(root, 'browser-workers'), { recursive: true });
  appendFileSync(movedPath(root), `${JSON.stringify({ jobId: row.jobId, reason: row.reason, at: row.at })}\n`, { mode: 0o600 });
}

export function summarizeMovedJobs(root: string): Array<{ reason: MoveReason; count: number; newest: string }> {
  let contents: string;
  try { contents = readFileSync(movedPath(root), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  const jobs = new Map<string, MovedJob>();
  for (const line of contents.split('\n')) {
    try {
      const row = JSON.parse(line) as MovedJob;
      if (!row || typeof row.jobId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(row.jobId) ||
          !reasons.has(row.reason) || typeof row.at !== 'string' || !Number.isFinite(Date.parse(row.at))) continue;
      if (!jobs.has(row.jobId)) jobs.set(row.jobId, row);
    } catch { /* Ignore one damaged record and retain the valid rows. */ }
  }
  const counts = new Map<MoveReason, { reason: MoveReason; count: number; newest: string }>();
  for (const row of jobs.values()) {
    const group = counts.get(row.reason) ?? { reason: row.reason, count: 0, newest: row.at };
    group.count++;
    if (Date.parse(row.at) > Date.parse(group.newest)) group.newest = row.at;
    counts.set(row.reason, group);
  }
  return [...counts.values()].sort((a, b) => Date.parse(b.newest) - Date.parse(a.newest) || a.reason.localeCompare(b.reason));
}
