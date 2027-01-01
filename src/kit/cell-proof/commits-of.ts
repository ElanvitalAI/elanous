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
/** Which of the named files differ between each commit and `main`, from one start of git. Before, git compared the whole tree of each of 422 commits with main:
 *  80 to 87 s in a round on a busy HQ, and the same in a one-cell run (12-28). Only the files that a proof names are looked at. A commit that is not here, or
 *  one with a file that either side does not hold, is not in the answer and is asked by itself, as before. Nothing is fetched. */
export function changedAmong(git: GitRun, needs: ReadonlyMap<string, ReadonlySet<string>>, main: string): ReadonlyMap<string, ReadonlySet<string>> {
  const out = new Map<string, ReadonlySet<string>>(), ask = [...needs].filter(([from]) => FULL.test(from) && from !== main);
  if (!ask.length || !FULL.test(main)) return out;
  const files = [...new Set(ask.flatMap(([, named]) => [...named]))];
  if (files.some(f => f.includes('\n'))) return out;
  const names = [...files.map(f => `${main}:${f}`), ...ask.flatMap(([from, named]) => [`${from}^{commit}`, ...[...named].map(f => `${from}:${f}`)])];
  const r = git(['cat-file', '--batch-check=%(objectname)', '--buffer'], { env: { GIT_NO_LAZY_FETCH: '1' }, input: names.join('\n') + '\n' });
  const said = r.status === 0 ? r.stdout.split('\n').slice(0, -1) : [];
  if (said.length !== names.length) return out;
  const blob = (at: number): string | undefined => FULL.test(said[at]!) ? said[at] : undefined;
  const now = new Map(files.map((f, i) => [f, blob(i)] as const));
  let at = files.length;
  for (const [from, named] of ask) {
    const here = blob(at++), then = [...named].map(f => [f, blob(at++)] as const);
    if (here && then.every(([f, b]) => b && now.get(f))) out.set(from, new Set(then.filter(([f, b]) => b !== now.get(f)).map(([f]) => f)));
  }
  return out;
}
