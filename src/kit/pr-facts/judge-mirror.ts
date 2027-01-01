import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { gitAt } from '../../git-fs/smart-run.js';
import { resolveGateRemoteSettings } from '../../self-implement/gate-remote.js';
import { getUserConfig } from '../../user-config/reader.js';
import { ownChangeLines, receiptDeltaFacts, SHA40 } from '../smart-merge/delta.js';

function gatePath() {
  const path = resolveGateRemoteSettings(getUserConfig().gateRemote).mirror;
  return path.startsWith('~/') ? join(homedir(), path.slice(2)) : path;
}

/** The first-parent line of the last main that was read. A commit's line never changes, so every reader of the process shares it (12-28: five readings, 35 s of one round). */
const lines = new Map<string, Line>(); // by repository: the mirror's line and headquarters' own

type Line = { main: string; at: Map<string, number> };   // the number falls towards the newest commit
function wholeLine(git: ReturnType<typeof gitAt>, now: string): Line['at'] | null {
  const r = git(['rev-list', '--first-parent', now]);
  return r.status === 0 ? new Map(r.stdout.trim().split('\n').map((sha, i) => [sha, i] as const)) : null;
}
/** Main moves several times in a round, and reading its whole line (41,000 commits) each time took 11 of the 100 seconds of collecting (12-29): the new commits
 *  are put before the line that is known. undefined = the known main is not on the new line (main was rewritten): read it whole. */
function longer(git: ReturnType<typeof gitAt>, had: Line, now: string): Line['at'] | undefined {
  const r = git(['rev-list', '--first-parent', '--parents', `${had.main}..${now}`]);
  const added = r.status === 0 ? r.stdout.trim().split('\n').filter(Boolean).map(row => row.split(' ')) : [];
  if (!added.length || added.at(-1)![1] !== had.main) return undefined;
  const newest = had.at.get(had.main)! - added.length;
  return new Map([...added.map(([sha], i) => [sha!, newest + i] as const), ...had.at]);
}

// Lazy so a fully cached tick needs no fetch. A coordinator without a bare
// gate mirror keeps the same pull namespace in its local repository.
export function judgeMirror(repo: string, prs: number[], path = gatePath()): Omit<ReturnType<typeof createJudgeMirror>, 'main' | 'settled'> & { main?: () => string | null; settled?: (then: string, landing: string | undefined) => boolean } {
  return createJudgeMirror(repo, prs, path);
}

function createJudgeMirror(repo: string, prs: number[], path: string) {
  const git = gitAt(existsSync(path) ? path : repo);
  const main = 'refs/remotes/origin/main';
  const mainOf = (g: typeof git): string | null => {
    const r = g(['rev-parse', '--verify', 'origin/main^{commit}']); // this form is read from the ref's own file, without starting git
    const sha = r.stdout.trim();
    return r.status === 0 && SHA40.test(sha) ? sha : null;
  };
  const lineAt = (dir: string, now: string) => {
    const had = lines.get(dir);
    if (had?.main === now) return had.at;
    const g = gitAt(dir), at = (had && longer(g, had, now)) ?? wholeLine(g, now);
    if (!at) return null; // an unread line is not kept for the others
    lines.set(dir, { main: now, at });
    return at;
  };
  let heads: Map<number, string> | undefined;
  function prepare() {
    if (heads) return heads;
    heads = new Map();
    const remote = gitAt(repo)(['remote', 'get-url', 'origin']).stdout.trim();
    const refs = [...new Set(prs)].filter(n => Number.isSafeInteger(n) && n > 0)
      .map(n => `+refs/pull/${n}/head:refs/pull/${n}/head`);
    if (remote && refs.length) git(['fetch', '-q', '--no-tags', '--no-write-fetch-head', '--', remote,
      '+refs/heads/main:' + main, ...refs]);
    const result = git(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/pull']);
    for (const [, n, sha] of result.stdout.matchAll(/^refs\/pull\/(\d+)\/head ([a-f0-9]{40})$/gm)) heads.set(Number(n), sha!);
    return heads;
  }
  return {
    /** Current readable main of the same mirror used for diffs. */
    main() {
      return mainOf(git);
    },
    /** JUDGE-FACTS-OUTLIVE-MAIN: what a landed PR changed no longer depends on main once it was read against a main that holds the landing.
     *  The landing is newer than the PR's head, so that head can never hold it or anything after it: their merge base stays where it was.
     *  FACTS-NEWER-THAN-THE-MIRROR (12-29): the mirror moves only when somebody fetches into it. It stood for 35 minutes while the readers read against
     *  headquarters' newer main; every new answer was thrown away and asked for again. A commit that the mirror does not know yet is looked up on
     *  headquarters' own line, which must hold the mirror's main as well.
     *  One git call for all PRs. False = the reading was older than the landing, or main was rewritten: read again. */
    settled(then: string, landing: string | undefined) {
      const now = this.main();
      if (!now || !landing || !SHA40.test(then)) return false;
      const here = existsSync(path) ? path : repo;
      let at = lineAt(here, now);
      if (at && here !== repo && !(at.has(then) && at.has(landing))) {
        const own = mainOf(gitAt(repo)), wider = own && own !== now ? lineAt(repo, own) : null;
        if (wider?.has(now)) at = wider;
      }
      const read = at?.get(then), landed = at?.get(landing);
      return read !== undefined && landed !== undefined && read <= landed;
    },
    /** GitHub's pull ref after this batch's fetch · null = absent. */
    head: (pr: number) => prepare().get(pr) ?? null,
    paths(base: string, head: string) {
      if (!SHA40.test(base) || !SHA40.test(head)) return null;
      prepare();
      const r = git(['diff', '--name-only', '-z', base + '...' + head]);
      return r.status === 0 ? r.stdout.split('\0').filter(Boolean) : null;
    },
    ownChange(pr: number, head: string) {
      if (prepare().get(pr) !== head) return null;
      // One git call: `main...head` is the diff from their merge base (prDelta spends six on a patch-id nobody reads here).
      const d = git(['diff', '--no-ext-diff', '--no-color', '--binary', `${main}...${head}`]);
      return d.status === 0 ? ownChangeLines(d.stdout) : null;
    },
    delta(pr: number, old: string, head: string) {
      return prepare().get(pr) === head ? receiptDeltaFacts(git, old, head, main) : null;
    },
  };
}
