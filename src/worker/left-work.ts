// WHAT-A-BODY-LEAVES-GETS-A-NAME — HQ takes in only the names under `capsule.ref_prefix`, and only the goal of a body gets one.
//
// S: a body leaves more than its goal's checkpoint: a `capsule/*` branch of a finished try, the folder a repair put back (`refs/body-wrap/*`), a refused
//    result, a stash, a work copy with no branch. C: nobody named those under the prefix, so they died with the server (12-29: 414 such commits on five leaving
//    servers). Q: how does HQ get them without a new door? A: at the end of each body the supervisor gives every commit that neither origin nor a saved name
//    holds a name of its own, `<prefix>left-<commit>`, and the pull that runs anyway brings it.
// Observe = one output line per body · judge = git's own answer to «which of these does nobody hold» · heal = what is not named now is named at the next end.
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHECKPOINT_IDENT, OWN_COMMITS, checkpointTokenPatterns, keySearchPaths, newKeyLine, tokenPattern, type SpotCheckpointPolicy } from './spot-checkpoint.js';

export const LEFT = 'left-';
/** Names that are no work of a body, or saved already. */
const NOT_WORK = /^refs\/(remotes|tags|prefetch|op-keep|elanous-resume)\//;
type Git = (args: readonly string[], more?: { env?: Record<string, string>; input?: string }) => Promise<string>;

/** git without blocking the other bodies of this process. No commit is fetched to answer a question. */
export const liveGit = (cwd: string, signal: AbortSignal): Git => (args, more = {}) => new Promise((done, fail) => {
  const child = execFile('git', [...args], { cwd, encoding: 'utf8', maxBuffer: 1 << 28, signal, env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0', ...more.env } },
    (error, stdout) => error ? fail(Object.assign(error, { status: error.code })) : done(stdout));
  child.stdin?.on('error', () => { /* git ended first: its own answer tells why */ });
  child.stdin?.end(more.input ?? '');
});

/** The copy that may leave: the commit itself, or, when it or its history holds what never leaves a server, one commit on main with everything else. */
export async function copyOf(git: Git, tip: string, never: readonly string[], index: string): Promise<{ sha: string; without: string[] } | null> {
  const from = (await git(['merge-base', tip, 'refs/remotes/origin/main']).catch(() => '')).trim();
  if (!from) return null;   // no history in common with main: a test made it
  const names = (out: string) => out.split('\0').filter(Boolean), globs = never.map(x => `:(glob)${x}`), token = checkpointTokenPatterns().flatMap(x => ['-e', x]);
  const changed = names(await git(['diff', '--no-renames', '--name-only', '--diff-filter=d', '-z', from, tip]));
  const files = names(await git(['diff', '--no-renames', '--name-only', '--diff-filter=d', '-z', from, tip, '--', ...globs]));
  const mine = new Set(changed), found = (args: readonly string[]) => git(args).catch((e: { status?: number }) => { if (e.status === 1) return ''; throw e; });
  const hits: string[] = [];
  for (const p of keySearchPaths(changed)) hits.push(...names(await found(['grep', '-lzE', ...token, tip, '--', ...p])).map(f => f.slice(tip.length + 1)).filter(f => mine.has(f)));
  const said = (rev: string, file: string) => found(['grep', '-hE', ...token, rev, '--', `:(literal)${file}`]), without = [...files];
  for (const f of hits) if (!without.includes(f) && newKeyLine(await said(tip, f), [await said(from, f), await said('refs/remotes/origin/main', f)])) without.push(f);
  const own = [...OWN_COMMITS.split(' '), `${from}..${tip}`];
  if (!without.length && !(await git([...own, '--', ...globs])).trim() && !(await git([...own, '-G', tokenPattern()])).trim()) return { sha: tip, without };
  rmSync(index, { force: true });
  const env = { GIT_INDEX_FILE: index };
  await git(['read-tree', tip], { env });
  if (without.length) await git(['reset', '-q', from, '--', ...without.map(f => `:(literal)${f}`)], { env });
  const tree = (await git(['write-tree'], { env })).trim();
  const why = without.length ? `left on the server, by name:\n${without.join('\n')}` : 'its earlier commits hold a line that looks like a key';
  return { sha: (await git(['commit-tree', tree, '-p', from, '-m', `copy of ${tip}\n\n${why}`], { env: CHECKPOINT_IDENT })).trim(), without };
}

/** Names what the bodies of this repository left and nobody holds. `live` = folders of bodies that still work: their own end names their work.
 *  It never throws and never runs past the limit: the end of a body does not wait for it longer. */
export async function nameLeftWork(input: { readonly repo: string; readonly policy: Pick<SpotCheckpointPolicy['capsule'], 'refPrefix' | 'neverCopy' | 'leftWork'>; readonly live?: readonly string[] }): Promise<{ named: number; reduced: number; waiting: number; line: string }> {
  const { refPrefix, neverCopy, leftWork } = input.policy, r = { named: 0, reduced: 0, waiting: 0 };
  const dir = mkdtempSync(join(tmpdir(), 'elanous-left-')), git = liveGit(input.repo, AbortSignal.timeout(leftWork.budgetSec * 1000));
  try {
    const live = { has: (at: string) => (input.live ?? []).some(w => at === w || at.startsWith(`${w}/`) || at.startsWith(`${w}.worktrees/`)) }, tips = new Set<string>(), saved: string[] = [], held = new Set<string>();
    const copies = (await git(['worktree', 'list', '--porcelain'])).split('\n\n').map(block => ({ at: /^worktree (.+)$/m.exec(block)?.[1] ?? '', head: /^HEAD ([0-9a-f]{40})$/m.exec(block)?.[1], branch: /^branch (.+)$/m.exec(block)?.[1] }));
    const busy = new Set(copies.filter(c => live.has(c.at)).map(c => c.branch));
    for (const c of copies) if (c.head && !live.has(c.at) && !/^0+$/.test(c.head)) tips.add(c.head);
    for (const row of (await git(['for-each-ref', '--format=%(objecttype) %(objectname) %(refname)'])).split('\n')) {
      const [type, sha, ref] = row.split(' ');
      if (type !== 'commit' || !sha || !ref) continue;
      if (ref.startsWith(refPrefix)) { saved.push(`^${sha}`); if (ref.startsWith(refPrefix + LEFT)) held.add(ref.slice((refPrefix + LEFT).length)); }
      else if (ref.startsWith('refs/remotes/origin/')) saved.push(`^${sha}`);
      else if (!NOT_WORK.test(ref) && !busy.has(ref)) tips.add(sha);
    }
    for (const sha of (await git(['stash', 'list', '--format=%H'])).split('\n')) if (sha) tips.add(sha);
    // A tip that a later one holds needs no name of its own, and one named before (also as a copy without a file) is done.
    const only = new Set((await git(['rev-list', '--stdin'], { input: [...tips, ...saved].join('\n') + '\n' })).split('\n').filter(sha => tips.has(sha)));
    const inner = only.size ? new Set((await git(['rev-list', '--parents', '--stdin'], { input: [...only, ...saved].join('\n') + '\n' })).split('\n').flatMap(l => l.split(' ').slice(1))) : new Set<string>();
    const due = [...only].filter(sha => !inner.has(sha) && !held.has(sha.slice(0, 12)));
    r.waiting = due.length;
    for (const tip of due) {
      const copy = await copyOf(git, tip, neverCopy, join(dir, 'index'));
      r.waiting--;
      if (!copy) continue;
      await git(['update-ref', `${refPrefix}${LEFT}${tip.slice(0, 12)}`, copy.sha]);
      r.named++;
      if (copy.sha !== tip) r.reduced++;
    }
    return { ...r, line: r.named ? `LEFT-WORK named ${r.named}${r.reduced ? `, ${r.reduced} of them without files that never leave a server` : ''}` : '' };
  } catch (error) {
    return { ...r, line: `LEFT-WORK named ${r.named}, ${r.waiting} wait for the next end: ${String(error).split('\n')[0]!.slice(0, 160)}` };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
