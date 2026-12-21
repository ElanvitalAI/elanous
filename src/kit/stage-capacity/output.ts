import { resolve } from 'node:path';
import { runGhCliWithResult } from '../../git-fs/gh-cli.js';
import { runGitCommand } from '../../git-fs/runner.js';

export interface OutputIo {
  pulls(page: number, timeout: number): { number: number; created_at: string }[];
  git(args: string[], timeout: number): string | null;
}

const cwd = resolve(import.meta.dir, '../../..');
const pageSize = 100; // GitHub REST pagination maximum
export const liveOutput: OutputIo = {
  pulls(page, timeoutMs) {
    // Harvest totals cannot distinguish a retry from a new PR. Include already merged and closed work.
    const url = `repos/{owner}/{repo}/pulls?state=all&sort=created&direction=desc&per_page=${pageSize}&page=${page}`;
    const r = runGhCliWithResult(['api', url, '--jq', '[.[] | {number,created_at}]'], { cwd, timeoutMs });
    if (!r.ok) throw new Error('PR creation history unavailable');
    return JSON.parse(r.stdout.toString());
  },
  git(args, timeout) {
    const r = runGitCommand(cwd, args, { timeout });
    return r.status === 0 ? r.stdout : null;
  },
};

export function createdPrs(io: OutputIo, from: number, now: number, timeout: number): number | null {
  const ids = new Set<number>();
  const deadline = Date.now() + timeout;
  try {
    for (let page = 1; Date.now() < deadline; page++) {
      const rows = io.pulls(page, Math.max(1, deadline - Date.now()));
      for (const row of rows) {
        const at = Date.parse(row.created_at);
        if (!Number.isFinite(at) || !Number.isSafeInteger(row.number)) return null;
        if (at < from) return ids.size;
        if (at <= now) ids.add(row.number);
      }
      if (rows.length < pageSize) return ids.size;
    }
  } catch { /* unavailable or partial history is unmeasured */ }
  return null;
}

export function mainLands(io: OutputIo, from: number, now: number, timeout: number, train: ReadonlyMap<number, string>): number | null {
  const args = ['log', '--first-parent', '--format=%H%x09%s', '--since=' + new Date(from).toISOString(), '--until=' + new Date(now).toISOString()];
  const log = io.git([...args, 'origin/main'], timeout) ?? io.git([...args, 'main'], timeout);
  if (log === null) return null;
  const commits = new Set<string>(), prs = new Set<number>();
  for (const line of log.split('\n')) {
    if (!line) continue;
    const [sha, subject] = line.split('\t');
    if (!sha || subject === undefined) return null;
    commits.add(sha);
    const pr = subject.match(/^Merge pull request #(\d+)\b/u) ?? subject.match(/\(#(\d+)\)$/u);
    if (pr) prs.add(Number(pr[1]));
  }
  for (const [pr, sha] of train) if (!prs.has(pr)) commits.add(sha || '#' + pr);
  return commits.size;
}
