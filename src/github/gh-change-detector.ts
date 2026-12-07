import { runGitCommand } from '../git-fs/runner.js';
import type { GitRunner } from '../git-fs/retry.js';

const shaPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

/** Compare one remote ref and, if changed, return the tip actually fetched. */
export function detectRemoteChange(cwd: string, remote: string, ref: string, previousSha: string, runner?: GitRunner): { changed: boolean; sha: string } {
  if (!ref.startsWith('refs/') || /[\s*?\[\\]/.test(ref) || !shaPattern.test(previousSha)) {
    throw new Error('Invalid remote ref or previous SHA');
  }
  const probe = runGitCommand(cwd, ['ls-remote', '--refs', '--', remote, ref], {}, runner);
  if (probe.status !== 0) throw new Error(`git ls-remote failed: ${probe.stderr}`);
  const rows = probe.stdout.split(/\r?\n/).filter(Boolean);
  const matches: string[] = [];
  for (const row of rows) {
    const match = /^([0-9a-fA-F]+)\t([^\s]+)$/.exec(row);
    if (!match || !shaPattern.test(match[1]!)) throw new Error('Invalid git ls-remote response');
    if (match[2] === ref) matches.push(match[1]!.toLowerCase());
  }
  if (matches.length !== 1) throw new Error('Remote ref missing or ambiguous');
  const sha = matches[0]!;
  if (sha === previousSha.toLowerCase()) return { changed: false, sha };
  const fetch = runGitCommand(cwd, ['fetch', '--porcelain', '--verbose', '--no-tags', '--no-recurse-submodules', '--', remote, ref], {}, runner);
  if (fetch.status !== 0) throw new Error(`git fetch failed: ${fetch.stderr}`);
  const lines = fetch.stdout.split(/\r?\n/).filter(Boolean);
  const fetched = lines.map(line => /^[ *+!=\-] [0-9a-fA-F]+ ([0-9a-fA-F]+) (?:FETCH_HEAD|refs\/\S+)$/.exec(line)).filter(Boolean);
  if (fetched.length !== 1 || !shaPattern.test(fetched[0]![1]!)) throw new Error('Invalid git fetch response');
  const fetchedSha = fetched[0]![1]!.toLowerCase();
  return { changed: fetchedSha !== previousSha.toLowerCase(), sha: fetchedSha };
}
