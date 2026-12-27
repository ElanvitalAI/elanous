import type { GitRun } from '../../git-fs/smart-run.js';

/** Is a commit part of `main`? All commits of main are read once: a round asks about more than a thousand landings, and one start of git for each of them
 *  took four minutes on a busy HQ. A name that is no full hash, or a main that cannot be listed, is asked one by one as before. */
export function commitsOf(git: GitRun, main: string): (commit: string) => boolean {
  let all: ReadonlySet<string> | undefined; const asked = new Map<string, boolean>();
  return commit => {
    if (/^[0-9a-f]{40}$/u.test(commit)) {
      if (!all) { const list = git(['rev-list', main]); all = new Set(list.status === 0 ? list.stdout.split('\n').filter(Boolean) : []); }
      if (all.size) return all.has(commit);
    }
    if (!asked.has(commit)) asked.set(commit, git(['merge-base', '--is-ancestor', commit, main]).status === 0);
    return asked.get(commit)!;
  };
}

const FULL = /^[0-9a-f]{40}$/u;
/** The files that differ between `main` and each of these commits, from one start of git. A commit that is not in the answer (not here, or the same files)
 *  is asked by itself, as before. Nothing is fetched: one missing commit would hold the whole list. */
export function changedSince(git: GitRun, froms: readonly string[], main: string): ReadonlyMap<string, ReadonlySet<string>> {
  const out = new Map<string, Set<string>>(), ask = froms.filter(f => FULL.test(f) && f !== main);
  if (ask.length < 2 || !FULL.test(main)) return out;
  const env = { GIT_NO_LAZY_FETCH: '1' }, here = git(['cat-file', '--batch-check=%(objectname) %(objecttype)'], { env, input: ask.join('\n') + '\n' });
  const known = here.stdout.split('\n').flatMap(line => { const [name, type] = line.split(' '); return type === 'commit' ? [name!] : []; });
  if (here.status !== 0 || !known.length) return out;
  // For `<commit> <main>` git names the commit, then the files. `-z`: a name with a special character stays as it is.
  const d = git(['diff-tree', '--stdin', '-r', '-z', '--name-only', '--no-renames'], { env, input: known.map(f => `${f} ${main}\n`).join('') });
  if (d.status !== 0) return out;
  let now: Set<string> | undefined;
  for (const part of d.stdout.split('\0').filter(Boolean)) { if (FULL.test(part) && known.includes(part)) out.set(part, now = new Set()); else now?.add(part); }
  return out;
}
