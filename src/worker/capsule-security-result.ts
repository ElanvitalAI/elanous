// SUBAGENT-RESULT-SECURITY: a subagent may start work whose security class is unknown, so its result is judged by the files it really
// changed, right before anything leaves the capsule. Two callers: the capsule's pre-push hook (the body's own push) and the parent
// (salvage push, HQ ship, overlay handoff).
// Observation: the refusal is the end reason and the hook ledger row. Decision: the one security table through security4Hits.
// Recovery: the reason carries the word the conductor's escalation reads, so the goal continues on a child harness.
import { execFileSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseSecurity4Policy, security4Hits, security4PolicyPath } from '../judge-butler/done-when.js';

export const REFUSED = 'workspace-requires-child-harness: subagent result not exported';

/** Every path that differs from `base`: committed (both names of a rename, deletions) and, unless `commitOnly`, uncommitted and untracked. */
export function changedSince(cwd: string, base: string, head = 'HEAD', commitOnly = false): string[] {
  const git = (...args: string[]) => {
    // Git can list more than the child-process pipe buffer; keep stdout on disk instead.
    const dir = mkdtempSync(join(tmpdir(), 'capsule-paths-'));
    try {
      const file = join(dir, 'paths');
      const fd = openSync(file, 'wx');
      try {
        execFileSync('git', ['--no-replace-objects', '--shallow-file', '', ...args], { cwd, stdio: ['ignore', fd, 'pipe'], timeout: 30_000,
          env: { ...process.env, GIT_GRAFT_FILE: '/dev/null' } });
      } finally { closeSync(fd); }
      const output = readFileSync(file, 'utf8');
      if (output && !output.endsWith('\0')) throw Error('incomplete Git path listing');
      return output.split('\0').filter(Boolean);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  const diff = ['diff', '--no-renames', '--no-ext-diff', '--ignore-submodules=none', '--name-only', '-z', base];
  return [...new Set([...git(...diff, head, '--'),
    ...(commitOnly ? [] : [...git(...diff, '--'), ...git('ls-files', '--others', '--exclude-standard', '-z', '--', ':/')])])];
}

/** Which of `paths` this result itself changed. A body may start again from a newer main, and files that main already holds in the same
 *  content are not its change. It may also start from an older main (12-23: a server's `origin/main` was three hours behind, and what others
 *  had landed since was counted as the body's), so a file must also differ from where the result left main: two file states are compared,
 *  not commits, so a change made only inside a merge counts. Without that point nothing can be judged, and the caller refuses. Main is asked from its repository, outside the checkout: every ref and setting inside is the body's to edit. */
function notOnMain(cwd: string, paths: readonly string[], mainUrl: string, head: string | undefined, commitOnly?: boolean): string[] {
  const run = (at: string, ...args: string[]) => execFileSync('git', args, { cwd: at, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000,
    env: { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_GRAFT_FILE: '/dev/null', GIT_TERMINAL_PROMPT: '0' } });
  const main = run(tmpdir(), 'ls-remote', mainUrl, 'refs/heads/main').split('\t')[0]!;
  if (!/^[a-f0-9]{40}$/.test(main)) throw Error('main was not found in the repository');
  try { run(cwd, 'cat-file', '-e', `${main}^{commit}`); }
  catch { run(cwd, 'fetch', '-q', '--no-tags', '--no-write-fetch-head', mainUrl, main); }
  const own = new Set(changedSince(cwd, main, head, commitOnly));
  // The parents are read from the commits themselves: a graft, a replaced object or a commit-graph file could name others, and the shallow
  // file could hide some. A server's own repository may really be shallow (two of ours are): the answer lies far above its end, and a walk
  // that does reach the end finds a parent missing and fails, which is a refusal.
  const forks = run(cwd, '--shallow-file', '', '--no-replace-objects', '-c', 'core.commitGraph=false', 'merge-base', '--all', main, head ?? 'HEAD').trim().split('\n');
  const sinceFork = new Set(forks.flatMap(fork => changedSince(cwd, fork, head, commitOnly)));
  return paths.filter(path => own.has(path) && sinceFork.has(path));
}

/** What a refused body had already sent past the hook, for the receipt: remote branches whose head this checkout once had. */
export function exportedBranches(cwd: string, base: string, remote: string): string {
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 }).trim().split('\n');
  try {
    const own = new Set([...git('reflog', '--format=%H', 'HEAD'), ...git('rev-parse', 'HEAD')].filter(sha => sha !== base));
    const names = git('ls-remote', '--heads', remote).map(line => line.split('\trefs/heads/')).filter(([sha, name]) => own.has(sha!) && name !== 'main').map(([, name]) => name!);
    return names.length ? `branch already on the remote: ${names.slice(0, 5).join(', ')}` : 'no branch on the remote';
  } catch { return 'branches on the remote not measured'; }
}

/** One line when this result must not leave the capsule, else null. The policy is read strictly here: the shared loader falls back to a
 *  built-in table, and a result judged by a guess would leave. An unreadable policy or an unmeasured change is a refusal. */
export function securityResultRefusal(cwd: string, base: string, head?: string,
  options: { readonly commitOnly?: boolean; readonly policyPath?: string | undefined; readonly mainUrl?: string | undefined; readonly exactMain?: string | undefined } = {}): string | null {
  try {
    const table = parseSecurity4Policy(readFileSync(options.policyPath ?? security4PolicyPath(), 'utf8'));
    const changed = changedSince(cwd, base, head, options.commitOnly);
    let hits = security4Hits(changed, table);
    if (options.exactMain !== undefined) {
      if (!options.commitOnly || !head || !/^[a-f0-9]{40}$/.test(options.exactMain) || !/^[a-f0-9]{40}$/.test(head)) throw Error('exact main requires pinned commits');
      const differs = new Set(changedSince(cwd, options.exactMain, head, true));
      hits = security4Hits(changed.filter(path => differs.has(path)), table);
    } else if (hits.length && options.mainUrl) hits = security4Hits(notOnMain(cwd, changed, options.mainUrl, head, options.commitOnly), table);
    return hits.length ? `${REFUSED}, security files changed: ${hits.slice(0, 5).join(', ')}${hits.length > 5 ? ` and ${hits.length - 5} more` : ''}` : null;
  } catch (error) {
    return `${REFUSED}, changed files could not be judged: ${String(error).split('\n')[0]!.slice(0, 200)}`;
  }
}

/** The address of a remote, usable from any folder: git reads a relative path from the checkout's top, a URL or `host:path` as it is. */
export const remoteFrom = (top: string, url: string): string | undefined =>
  !url ? undefined : /^[^/]*:/.test(url) ? url : resolve(top, url);
