/**
 * git-bring: leaves behind what `git fetch --refmap= <remote> +<name>:<ref>…` leaves, and downloads only the commits that are not here.
 *
 * GIT-WALK-OF-OWN-COMMITS (12-28, headquarters out of memory): after a fetch git checks that everything the named commits need is here. It skips that check for commits
 * out of a downloaded pack. A commit that was MADE here and that no ref holds is walked, and as soon as one file of it is absent (the store is a partial clone) git reads
 * every downloaded pack to learn whether the file was promised: 40 CPU seconds and 3.7 GB for one commit, up to 16 minutes while the machine swapped, three or four at once.
 * So: ask the remote for the names (no walk), look which commits are absent, fetch exactly those, then set the refs.
 */
import { spawn, spawnSync } from 'node:child_process';

/** `refs/pull/7/head` (only bring the commit) or `refs/pull/7/head:refs/mine/7` (and put this ref on it, only forwards), `+refs/pull/7/head:refs/mine/7` (and put it there whatever it was on). */
export type BringSpec = string;
type Step = { args: string[]; input?: string; env?: Record<string, string> };
type Said = { ok: boolean; out: string };

const HERE = { GIT_NO_LAZY_FETCH: '1' };   // asking a partial clone for a commit would download it

function* steps(remote: string, specs: readonly BringSpec[]): Generator<Step, Map<string, string> | null, Said> {
  const pairs = specs.map(s => s.replace(/^\+/, '').split(':') as [string, string?]), names = [...new Set(pairs.map(([name]) => name))];
  if (!names.length) return new Map();
  const refs = pairs.flatMap(([, ref]) => ref ? [ref] : []), held = function* (): Generator<Step, Map<string, string>, Said> {
    const said = refs.length ? yield { args: ['for-each-ref', '--format=%(objectname) %(refname)', ...refs] } : { ok: true, out: '' };
    return new Map(said.out.split('\n').filter(Boolean).map(l => [l.slice(l.indexOf(' ') + 1), l.slice(0, l.indexOf(' '))] as const));
  };
  const before = yield* held();   // read before the remote is asked: another process that moves a ref meanwhile is newer than this answer
  const listed = yield { args: ['ls-remote', remote, ...names] };
  if (!listed.ok) return null;
  const at = new Map(listed.out.split('\n').map(l => l.split('\t')).filter(([sha, name]) => name && /^[0-9a-f]{40,64}$/.test(sha!)).map(([sha, name]) => [name!, sha!]));
  const found = new Map(names.flatMap(name => at.has(name) ? [[name, at.get(name)!] as const] : [])), tips = [...new Set(found.values())];
  if (!tips.length) return found;
  const looked = yield { args: ['cat-file', '--batch-check=%(objecttype)'], input: tips.map(t => `${t}^{commit}\n`).join(''), env: HERE };
  const kinds = looked.out.split('\n').filter(Boolean);
  const absent = looked.ok && kinds.length === tips.length ? tips.filter((_, i) => kinds[i] !== 'commit') : tips;
  if (absent.length && !(yield { args: ['fetch', '-q', '--no-tags', '--no-write-fetch-head', '--refmap=', remote, ...absent] }).ok) return null;
  const wanted = pairs.flatMap(([name, ref]) => ref && found.has(name) && before.get(ref) !== found.get(name) ? [[ref, found.get(name)!] as const] : []);
  for (const [ref, sha] of wanted) {
    const was = before.get(ref);
    if (was && !specs.some(s => s.startsWith('+') && s.endsWith(`:${ref}`)) && !(yield { args: ['merge-base', '--is-ancestor', was, sha] }).ok) return null;
  }
  const lines = wanted.map(([ref, sha]) => `update ${ref} ${sha} ${before.get(ref) ?? '0'.repeat(sha.length)}\n`).join('');
  if (lines && !(yield { args: ['update-ref', '--stdin'], input: lines }).ok) {
    const now = yield* held();   // the one that moved a ref may have put it on the same commit
    if (wanted.some(([ref, sha]) => now.get(ref) !== sha)) return null;
  }
  return found;
}

const MOST = 64 * 1024 * 1024; // not-policy: git stdout buffer cap
const envOf = (s: Step, base: NodeJS.ProcessEnv) => ({ ...base, ...s.env });

/** Name on the remote → its commit, which is now here. A name the remote does not have is absent from the answer. null = git could not do it; no ref was set. */
export function bring(repo: string, remote: string, specs: readonly BringSpec[], timeoutMs: number, env: NodeJS.ProcessEnv = process.env): Map<string, string> | null {
  const until = Date.now() + timeoutMs, work = steps(remote, specs);
  let next = work.next();
  while (!next.done) {
    const left = until - Date.now(), s = next.value;
    const r = left > 0 ? spawnSync('git', ['-C', repo, ...s.args], { encoding: 'utf8', input: s.input ?? '', timeout: left, maxBuffer: MOST, env: envOf(s, env) }) : null;
    next = work.next({ ok: r?.status === 0, out: String(r?.stdout ?? '') });
  }
  return next.value;
}

/** `bring`, awaited. */
export async function bringAsync(repo: string, remote: string, specs: readonly BringSpec[], timeoutMs: number, env: NodeJS.ProcessEnv = process.env): Promise<Map<string, string> | null> {
  const until = Date.now() + timeoutMs, work = steps(remote, specs);
  let next = work.next();
  while (!next.done) {
    const left = until - Date.now(), s = next.value;
    next = work.next(left > 0 ? await new Promise<Said>(done => {
      const child = spawn('git', ['-C', repo, ...s.args], { stdio: ['pipe', 'pipe', 'ignore'], timeout: left, env: envOf(s, env) }), parts: Buffer[] = [];
      child.stdout.on('data', (d: Buffer) => parts.push(d));
      child.on('error', () => done({ ok: false, out: '' }));
      child.on('close', code => done({ ok: code === 0, out: Buffer.concat(parts).toString('utf8') }));
      child.stdin.on('error', () => { /* git ended before it read this */ });
      child.stdin.end(s.input ?? '');
    }) : { ok: false, out: '' });
  }
  return next.value;
}

/** Is this commit here? A plain `cat-file -e` in a partial clone does not say no: it downloads. */
export const commitHere = (repo: string, sha: string, timeoutMs: number, env: NodeJS.ProcessEnv = process.env): boolean =>
  spawnSync('git', ['-C', repo, 'cat-file', '-e', `${sha}^{commit}`], { stdio: 'ignore', timeout: timeoutMs, env: { ...env, ...HERE } }).status === 0;

/** This is a fetch that only names commits, and all of them are here: running it changes nothing, but git walks every ref of the store for it (12-29: the
 *  book of pull requests asked 130 to 240 times an hour, one start for each pair of heads). */
export function bringsNothing(repo: string, args: readonly string[], timeoutMs: number, env: NodeJS.ProcessEnv = process.env): boolean {
  if (args[0] !== 'fetch') return false;
  const [, ...commits] = args.slice(1).filter(a => !a.startsWith('-'));   // the first plain word is the remote
  return commits.length > 0 && commits.every(c => /^[0-9a-f]{40}$/u.test(c)) && commits.every(c => commitHere(repo, c, timeoutMs, env));
}

/** The commit is here, or was fetched now, once and by its name. false = it could not be brought: whoever asked has not read it.
 *  MISSING-COMMIT-IS-SAID-AT-ONCE (12-29 06:14): the train asked for main's newest commit under the merge lock; the question alone took a minute, twice, and the whole train stood. */
export function bringCommit(repo: string, remote: string, sha: string, timeoutMs: number, env: NodeJS.ProcessEnv = process.env): boolean {
  if (commitHere(repo, sha, timeoutMs, env)) return true;
  const git = (...args: string[]) => spawnSync('git', ['-C', repo, ...args], { stdio: 'ignore', timeout: timeoutMs, env: { ...env, ...HERE } }).status === 0;
  // Without a named start git offers GitHub every ref it has: 42 and 45 s at headquarters, with main's last known commit 1 to 5 s (12-29).
  const near = `refs/remotes/${remote}/main`, from = git('rev-parse', '-q', '--verify', `${near}^{commit}`) ? [`--negotiation-tip=${near}`] : [];
  return git('fetch', '-q', '--no-tags', '--no-write-fetch-head', '--refmap=', ...from, remote, sha) && commitHere(repo, sha, timeoutMs, env);
}
