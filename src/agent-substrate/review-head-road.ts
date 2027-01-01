// REVIEW-HEAD-GOES-ALONG (12-31 13:22 KST: every review on a rented server ended with «gh auth login»). A rented server has no GitHub login and gets none.
// So headquarters confirms the head, puts it (and where it left main) into the server's repository over the ssh road of the fleet, and says so in a file of
// the call's outbox. The review body then answers the few questions it would ask GitHub from that repository. Whether the branch still stands at that
// head is asked again by headquarters when the body is done: a branch that moved never gets a verdict.
import { execFile, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const OID = /^[0-9a-f]{40}$/u;
type Said = { status: number | null; stdout: string; stderr: string };
type Run = (args: string[], timeoutMs: number, env?: NodeJS.ProcessEnv) => Said;

/** What headquarters read and sent. `base` = where the head left its base branch; `remote` + `branch` = the source branch it was confirmed on (none for a landed PR). */
export interface GivenHead { readonly pr: number; readonly head: string; readonly base: string; readonly baseRefOid: string; readonly remote?: string; readonly branch?: string }
/** `host`: this server could not take it, another one may. `head`: headquarters itself could not confirm or read it, so no server can be given it now. */
export type GaveHead = { readonly ok: true; readonly given: GivenHead } | { readonly ok: false; readonly at: 'host' | 'head'; readonly why: string };

export const givenHeadFile = (outbox: string, pr: string | number): string => join(outbox, 'pr-view', `${pr}.head.json`);
export function readGivenHead(outbox: string | null, pr: string | number): GivenHead | undefined {
  if (!outbox || !/^\d+$/u.test(String(pr))) return undefined;
  try {
    const g = JSON.parse(readFileSync(givenHeadFile(outbox, pr), 'utf8')) as GivenHead;
    return g.pr === Number(pr) && [g.head, g.base, g.baseRefOid].every(o => OID.test(o)) ? g : undefined;
  } catch { return undefined; }
}

/** The two doors of a review body, for PRs whose head was given: what the repository of this server can answer is answered there. Everything else goes on as before. */
export function overGivenHeads<T extends { gh: Run; git?: Run; reviewRepositoryPath?: string }>(deps: T, given: readonly GivenHead[], log: (event: string, data: Record<string, unknown>) => void = () => {}): T {
  if (!given.length || !deps.git) return deps;
  const raw = deps.git, repo = deps.reviewRepositoryPath;
  const local = (args: string[], timeoutMs: number) => raw([...(repo ? ['-C', repo] : []), ...args], timeoutMs, { ...process.env, GIT_NO_LAZY_FETCH: '1' });
  const here = (oid: string) => local(['cat-file', '-e', `${oid}^{commit}`], 10_000).status === 0;
  const absent: Said = { status: 1, stdout: '', stderr: 'HTTP 404: no commit found for SHA in the repository of this server' };
  /** Where `from` and a given head part. The whole history of the head is here, so a commit that is not here is not in it. */
  const partOf = (from: string, g: GivenHead): string | null => {
    if (from === g.baseRefOid) return g.base;
    const r = here(from) ? local(['merge-base', from, g.head], 15_000) : undefined;
    return r?.status === 0 && OID.test(r.stdout.trim()) ? r.stdout.trim() : null;
  };
  const gh: Run = (args, timeoutMs, env) => {
    if (args[0] === 'pr' && args[1] === 'diff') {
      const g = given.find(x => String(x.pr) === args[2]);
      if (g && args.length === 3) { log('review.head-given', { pr: g.pr, ask: 'diff' }); return local(['diff', `${g.base}..${g.head}`], timeoutMs); }
    }
    if (args[0] === 'pr' && args[1] === 'view' && args[4] === 'commits') {
      const g = given.find(x => String(x.pr) === args[2]);
      const r = g && local(['rev-list', '--reverse', `${g.base}..${g.head}`], timeoutMs);
      if (r?.status === 0) return { ...r, stdout: JSON.stringify({ commits: r.stdout.split('\n').filter(Boolean).map(oid => ({ oid })) }) };
    }
    const [, from, to] = args[0] === 'api' ? /\/compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})$/u.exec(args[1] ?? '') ?? [] : [];
    const g = to ? given.find(x => x.head === to) : undefined;
    if (g && from) {
      log('review.head-given', { pr: g.pr, ask: 'compare' });
      const base = partOf(from, g);
      if (!base) return absent;
      if (args.some(a => a.includes('vnd.github.diff'))) return local(['diff', `${base}..${g.head}`], timeoutMs);
      const ahead = local(['rev-list', '--count', `${base}..${g.head}`], timeoutMs);
      return ahead.status !== 0 ? ahead : { status: 0, stderr: '', stdout: JSON.stringify({ merge_base_commit: { sha: base }, ahead_by: Number(ahead.stdout),
        status: base !== from ? 'diverged' : from === g.head ? 'identical' : 'ahead' }) };
    }
    const [, path, ref] = args[0] === 'api' ? /\/contents\/(.+)\?ref=([0-9a-f]{40})$/u.exec(args[1] ?? '') ?? [] : [];
    if (path && ref && given.some(x => x.head === ref)) {
      const file = path.split('/').map(decodeURIComponent).join('/');
      const listed = local(['ls-tree', '--name-only', ref, '--', file], timeoutMs);
      return listed.status === 0 && !listed.stdout.trim() ? { status: 1, stdout: '', stderr: 'HTTP 404: Not Found' } : local(['show', `${ref}:${file}`], timeoutMs);
    }
    return deps.gh(args, timeoutMs, env);
  };
  const git: Run = (args, timeoutMs, env) => {
    // The branch stood here when headquarters sent the head; headquarters asks again when the review is done.
    const tip = args[0] === 'ls-remote' ? given.find(x => x.remote === args[1] && args[2] === `refs/heads/${x.branch}`) : undefined;
    if (tip) return { status: 0, stdout: `${tip.head}\trefs/heads/${tip.branch}\n`, stderr: '' };
    const r = raw(args, timeoutMs, env);
    // The copy of main on a server can be older than the place where the PR left main: then main's own changes would read as the PR's.
    const at = args.indexOf('merge-base'), g = at >= 0 && args.length === at + 3 ? given.find(x => x.head === args[at + 2]) : undefined;
    if (!g || !['main', 'origin/main', g.baseRefOid].includes(args[at + 1]!)) return r;
    return r.status !== 0 || r.stdout.trim() !== g.base && local(['merge-base', '--is-ancestor', r.stdout.trim(), g.base], 15_000).status === 0
      ? { status: 0, stdout: `${g.base}\n`, stderr: '' } : r;
  };
  return { ...deps, gh, git };
}

export interface Ask { readonly host: string; readonly pr: number; /** the PR facts headquarters read for this call (JSON) */ readonly view: string; /** the review repository on the server, `~/…` */ readonly repo: string;
  readonly cwd?: string; readonly gitSsh?: string }

/** One head to one server, in a process of its own: many reviews wait in one process, and git and ssh here take seconds. */
export function giveReviewHead(ask: Ask, timeoutMs: number): Promise<GaveHead> {
  const no = (why: string): GaveHead => ({ ok: false, at: 'host', why });
  return new Promise(resolve => {
    const child = spawn(process.execPath, [join(import.meta.dir, 'review-head-send.ts')], { stdio: ['pipe', 'pipe', 'pipe'], timeout: timeoutMs });
    let out = '', err = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => { out += d; });
    child.stderr.setEncoding('utf8').on('data', (d: string) => { err = (err + d).slice(-400); });
    child.stdin.on('error', () => { /* the exit says it */ });
    child.once('error', e => resolve(no(`the head was not sent: ${String(e).slice(0, 160)}`)));
    child.once('close', (code, signal) => {
      try { resolve(JSON.parse(out.trim().split('\n').at(-1)!) as GaveHead); }
      catch { resolve(no(signal ? `the head was not there after ${Math.round(timeoutMs / 1000)} s` : `the head was not sent (exit ${code}): ${err.trim().split('\n').at(-1) ?? ''}`)); }
    });
    child.stdin.end(JSON.stringify(ask));
  });
}

/** Where the source branch is now. `gone` = GitHub answered and has no such branch: a landed PR loses its branch, and its head does not move any more.
 *  `unread` = GitHub gave no answer: that says nothing about the head. */
export type BranchNow = 'stands' | 'moved' | 'gone' | 'unread';
export async function givenHeadNow(g: GivenHead, ask = (remote: string, ref: string) => new Promise<string | null>(done => {
  execFile('git', ['ls-remote', remote, ref], { timeout: 15_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (e, out) => done(e ? null : String(out)));
})): Promise<BranchNow> {
  if (!g.remote || !g.branch) return 'stands';
  const ref = `refs/heads/${g.branch}`;
  const said = await ask(g.remote, ref) ?? await ask(g.remote, ref);
  if (said === null) return 'unread';
  const at = said.split('\n').find(l => l.endsWith(`\t${ref}`))?.split('\t')[0];
  return !at ? 'gone' : at === g.head ? 'stands' : 'moved';
}
