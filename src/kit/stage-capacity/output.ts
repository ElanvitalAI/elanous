import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fedGitDir, mainCommits } from '../../fed-state/main-landings.js';
import { runGhCliWithResult } from '../../git-fs/gh-cli.js';
import { runGitCommand } from '../../git-fs/runner.js';

export interface OpenHead { readonly number: number; readonly head: string; readonly draft: boolean }
export interface OutputIo {
  /** every open PR with its head, no older than maxAgeMs · null = no such list · absent = the caller does not have one */
  open?(stateRoot: string, now: number, maxAgeMs: number): readonly OpenHead[] | null;
  pulls(page: number, timeout: number): { number: number; created_at: string }[];
  /** the pull requests touched last among the closed ones, one page */
  closed?(timeout: number): { closed_at: string | null; merged_at: string | null; updated_at?: string }[];
  git(args: string[], timeout: number): string | null;
  commits?(from: number, now: number, timeout: number): readonly { sha: string; pr?: number }[] | null;
}

// Same main repository resolution as fed-observe (fedGitDir): ELANOUS_FED_GIT_DIR first, then HQ bare repo,
// falling back to the checkout root only when neither is configured/present (an installed package is not a git repo, so git fails -> null).
export const outputRepo = () => {
  const dir = fedGitDir();
  return process.env.ELANOUS_FED_GIT_DIR || existsSync(dir) ? dir : resolve(import.meta.dir, '../../..');
};
const pageSize = 100; // GitHub REST pagination maximum
export const liveOutput: OutputIo = {
  // The list every reader shares: no GitHub call of its own.
  open(stateRoot, now, maxAgeMs) {
    const repo = (require('../../land-graph/land-repo.js') as typeof import('../../land-graph/land-repo.js')).liveLandRepo();
    const s = (require('../gh-governor/open-pr-snapshot.js') as typeof import('../gh-governor/open-pr-snapshot.js')).readOpenPrSnapshotFile(stateRoot, { slug: repo.slug, cwd: repo.root ?? outputRepo() });
    return s && now - s.fetchedAt <= maxAgeMs ? s.prs.map(p => ({ number: p.number, head: p.headRefOid, draft: p.isDraft === true })) : null;
  },
  pulls(page, timeoutMs) {
    // Harvest totals cannot distinguish a retry from a new PR. Include already merged and closed work.
    const url = `repos/{owner}/{repo}/pulls?state=all&sort=created&direction=desc&per_page=${pageSize}&page=${page}`;
    const r = runGhCliWithResult(['api', url, '--jq', '[.[] | {number,created_at}]'], { cwd: outputRepo(), timeoutMs });
    if (!r.ok) throw new Error('PR creation history unavailable');
    return JSON.parse(r.stdout.toString());
  },
  closed(timeoutMs) {
    const url = `repos/{owner}/{repo}/pulls?state=closed&sort=updated&direction=desc&per_page=${pageSize}`;
    const r = runGhCliWithResult(['api', url, '--jq', '[.[] | {closed_at,merged_at,updated_at}]'], { cwd: outputRepo(), timeoutMs });
    if (!r.ok) throw new Error('Closed PR history unavailable');
    return JSON.parse(r.stdout.toString());
  },
  git(args, timeout) {
    const r = runGitCommand(outputRepo(), args, { timeout });
    return r.status === 0 ? r.stdout : null;
  },
  commits(from, now, timeout) {
    return mainCommits(new Date(from), new Date(now), args => runGitCommand(outputRepo(), args, { timeout }));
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

/** GitHub cannot sort by closing time. A pull request is touched when it closes, so a full page holds every one that closed after its oldest
 *  touch, and an old one touched lately (a comment, a label) is left out instead of pushing a recent one out. */
function lastClosed(rows: ReturnType<NonNullable<OutputIo['closed']>>) {
  const oldest = rows.length < pageSize ? -Infinity : Math.min(...rows.map(r => Date.parse(r.updated_at ?? '')).filter(Number.isFinite));
  return rows.filter(r => Date.parse(r.closed_at ?? '') >= oldest);
}
/** Of the last `read` closed pull requests, those that ended since `from`, and how many of them landed. null = not read. */
export function endedPrs(io: OutputIo, from: number, now: number, timeout: number): { read: number; ended: number; landed: number } | null {
  if (!io.closed) return null;
  try {
    const rows = lastClosed(io.closed(timeout)), ended = rows.filter(r => { const at = Date.parse(r.closed_at ?? ''); return at >= from && at <= now; });
    return { read: rows.length, ended: ended.length, landed: ended.filter(r => r.merged_at).length };
  } catch { return null; }
}

/** What reached main, whoever landed it. null = main could not be read. */
function mainLog(io: OutputIo, from: number, now: number, timeout: number): { commits: Set<string>; prs: Set<number> } | null {
  if (io.commits) {
    const rows = io.commits(from, now, timeout);
    if (!rows) return null;
    const commits = new Set<string>(), prs = new Set<number>();
    for (const r of rows) {
      commits.add(r.sha);
      if (r.pr !== undefined) prs.add(r.pr);
    }
    return { commits, prs };
  }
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
  return { commits, prs };
}

export const mainLandedPrs = (io: OutputIo, from: number, now: number, timeout: number): ReadonlySet<number> | null => mainLog(io, from, now, timeout)?.prs ?? null;

export function mainLands(io: OutputIo, from: number, now: number, timeout: number, train: ReadonlyMap<number, string>): number | null {
  const log = mainLog(io, from, now, timeout);
  if (!log) return null;
  const { commits, prs } = log;
  for (const [pr, sha] of train) if (!prs.has(pr)) commits.add(sha || '#' + pr);
  return commits.size;
}
