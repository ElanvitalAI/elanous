import { spawnSync } from 'node:child_process';
import { CliUserError } from './cli-user-error.js';
import { remoteUrlVia } from '../git-fs/origin-url.js';
import { EVERY_OPEN_PR } from '../git-fs/every-open-pr.js';
import { ownerSeatFromPullRequest } from '../../scripts/release-loop/gate-bisect-owner-mail.js';

export interface CellOpenPullRequest {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly headRefName: string;
  readonly assignees: readonly string[];
}

export interface ManualSeatClaimDeps {
  readonly listOpenPullRequests?: (cellId: string) => readonly CellOpenPullRequest[];
}

export type OpenPullRequestRunner = (command: string, args: readonly string[], cwd: string) => {
  readonly status: number | null;
  readonly stdout: string;
  readonly error?: Error;
};

/** CLAIM-READS-EVERY-OPEN-PR: gh pages until the list ends. 12-23 08:24: 1021 pull requests were open and a stop at 1000 rows refused every claim
 *  of every seat. The number only has to stay far above what is open; a list that does reach it is
 *  incomplete, and then this cell's own pull requests are asked for alone. */
const OPEN_PR_ENUMERATION_LIMIT = EVERY_OPEN_PR;

function ownsCell(pr: Pick<CellOpenPullRequest, 'title' | 'body'>, cellId: string): boolean {
  const escaped = cellId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const scopedTitle = new RegExp(`^[a-z][a-z0-9-]*\\(${escaped}\\):`, 'i');
  const bracketTitle = new RegExp(`^\\[${escaped}\\](?:\\s|$)`, 'i');
  const firstBodyLine = pr.body.split(/\r?\n/, 1)[0] ?? '';
  const explicitBodyField = new RegExp(`^Cell ID:[ \\t]*${escaped}[ \\t]*$`, 'i');
  return scopedTitle.test(pr.title) || bracketTitle.test(pr.title) || explicitBodyField.test(firstBodyLine);
}

function parseOpenPullRequests(stdout: string): CellOpenPullRequest[] {
  let rows: unknown;
  try { rows = JSON.parse(stdout); }
  catch { throw new Error('open PR ownership check refused: gh returned invalid JSON'); }
  if (!Array.isArray(rows)) throw new Error('open PR ownership check refused: gh response must be an array');
  return rows.map((row, index) => {
    if (!row || typeof row !== 'object') throw new Error(`open PR ownership check refused: row ${index + 1} is malformed`);
    const value = row as Record<string, unknown>;
    if (!Number.isSafeInteger(value.number) || Number(value.number) < 1
      || typeof value.title !== 'string' || typeof value.body !== 'string' || typeof value.headRefName !== 'string'
      || !Array.isArray(value.assignees) || value.assignees.some((assignee) => typeof assignee !== 'string')) {
      throw new Error(`open PR ownership check refused: row ${index + 1} has invalid fields`);
    }
    return { number: Number(value.number), title: value.title, body: value.body, headRefName: value.headRefName,
      assignees: value.assignees as string[] };
  });
}

export function listOpenCellPullRequests(
  cellId: string,
  cwd = process.cwd(),
  run: OpenPullRequestRunner = (command, args, workdir) => {
    const result = spawnSync(command, [...args], { cwd: workdir, encoding: 'utf8', timeout: 90_000,
      maxBuffer: 256 * 1024 * 1024 });
    return { status: result.status, stdout: result.stdout ?? '', ...(result.error ? { error: result.error } : {}) };
  },
): CellOpenPullRequest[] {
  // GH-MIRROR-ORIGIN-URL-SAFE: the raw configured URL (a fetch mirror's insteadOf would turn get-url into a local path)
  let failure = '';
  const origin = remoteUrlVia((argv) => {
    const r = run('git', argv, cwd);
    if (r.error) failure = `: ${r.error.message}`;
    return r.error || r.status !== 0 ? null : r.stdout;
  });
  if (!origin) {
    throw new Error(`open PR ownership check refused: could not resolve target repository origin${failure}`);
  }
  const repo = githubRepositoryFromOrigin(origin);
  let rows: CellOpenPullRequest[];
  try { rows = everyOpenPullRequest(repo, cwd, run); }
  catch (listed) {
    // One unreadable list must not stop every seat: ask for this cell's pull requests alone, through REST (another quota than the list).
    try { rows = openPullRequestsNaming(cellId, repo, cwd, run); }
    catch (asked) { throw new Error(`${(listed as Error).message} · asked for this cell alone: ${(asked as Error).message}`); }
  }
  return rows.filter((pr) => ownsCell(pr, cellId));
}

function everyOpenPullRequest(repo: string, cwd: string, run: OpenPullRequestRunner): CellOpenPullRequest[] {
  const result = run('gh', ['pr', 'list', '--repo', repo, '--state', 'open',
    '--limit', String(OPEN_PR_ENUMERATION_LIMIT), '--json', 'number,title,body,headRefName,assignees',
    '--jq', '[.[] | {number,title,body,headRefName,assignees:[.assignees[].login]}]'],
  cwd);
  if (result.error || result.status !== 0) {
    throw new Error(`open PR ownership check refused: gh pr list failed${result.error ? `: ${result.error.message}` : ` (exit ${result.status})`}`);
  }
  const rows = parseOpenPullRequests(result.stdout ?? '');
  if (rows.length >= OPEN_PR_ENUMERATION_LIMIT) {
    throw new Error(`open PR ownership check refused: open PR enumeration reached ${OPEN_PR_ENUMERATION_LIMIT} rows and may be truncated`);
  }
  return rows;
}

function openPullRequestsNaming(cellId: string, repo: string, cwd: string, run: OpenPullRequestRunner): CellOpenPullRequest[] {
  const rest = (args: readonly string[]): string => {
    const r = run('gh', ['api', ...args], cwd);
    if (r.error || r.status !== 0) throw new Error(`gh api failed${r.error ? `: ${r.error.message}` : ` (exit ${r.status})`}`);
    return r.stdout;
  };
  const found = JSON.parse(rest(['--method', 'GET', 'search/issues', '-f', `q=repo:${repo} is:pr is:open in:title,body "${cellId}"`,
    '-f', 'per_page=100', '--jq', '{whole: ((.incomplete_results | not) and .total_count <= 100), numbers: [.items[].number]}'])) as { whole?: unknown; numbers?: unknown };
  if (found?.whole !== true || !Array.isArray(found.numbers)) throw new Error('the search for this cell is incomplete');
  // The search index is minutes behind, so the newest open pull requests are read directly. Without them the answer is not whole.
  const row = '{number,title,body:(.body // ""),headRefName:.head.ref,assignees:[.assignees[].login]}';
  const newest = parseOpenPullRequests(rest([`repos/${repo}/pulls?state=open&sort=created&direction=desc&per_page=100`, '--jq', `[.[] | ${row}]`]));
  const seen = new Set(newest.map((pr) => pr.number));
  return [...newest, ...found.numbers.map(Number).filter((n) => !seen.has(n))
    .flatMap((n) => parseOpenPullRequests(rest([`repos/${repo}/pulls/${n}`, '--jq', `[${row}]`])))];
}

function githubRepositoryFromOrigin(origin: string): string {
  const normalized = origin.trim().replace(/\.git$/i, '');
  const match = /^(?:https?:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([^/]+\/[^/]+)$/i.exec(normalized);
  if (!match?.[1]) throw new Error('open PR ownership check refused: origin is not a supported GitHub repository URL');
  return match[1];
}

/** Returns a refusal reason when another or unverified seat owns a matching open PR. */
export function manualSeatClaimOpenPrRefusal(
  cellId: string,
  claimant: string,
  pullRequests: readonly CellOpenPullRequest[],
): string | null {
  const conflicts = pullRequests.filter((pr) => ownsCell(pr, cellId))
    .map((pr) => ({ pr, owner: ownerSeatFromPullRequest({ headRefName: pr.headRefName, assignees: pr.assignees }) }))
    .filter(({ owner }) => owner !== claimant.toUpperCase());
  if (conflicts.length === 0) return null;
  const detail = conflicts.map(({ pr, owner }) => `#${pr.number} owner=${owner ?? `unresolved (${pr.assignees.join(', ') || 'unassigned'})`}`).join('; ');
  return `claim refused for ${cellId}: open PR ownership must match ${claimant}; ${detail}`;
}

export function assertManualSeatClaimOpenPrOwner(
  cellId: string,
  claimant: string,
  deps: ManualSeatClaimDeps = {},
  target?: string,
): void {
  const pullRequests = deps.listOpenPullRequests?.(cellId) ?? listOpenCellPullRequests(cellId);
  const refusal = manualSeatClaimOpenPrRefusal(cellId, claimant, pullRequests)
    ?? (target ? manualSeatClaimOpenPrRefusal(cellId, target, pullRequests) : null);
  if (refusal) throw new CliUserError(refusal);
}
