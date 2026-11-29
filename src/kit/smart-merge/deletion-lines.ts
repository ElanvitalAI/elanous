/**
 * SMART-MERGE-ONE — intended-removal lines (`의도된 삭제: <path> (<reason>)`) generated from structure, never from text.
 *
 * S: 85 conflicted PRs (11-29 DRAFT-TRIAGE c) waited on a hand to write the declaration line the stale-base guard asks for.
 * C: the guard (src/land-guard/stale-base-revert.ts) cannot tell a PR's intended rewrite from a stale copy by blame alone.
 * A: per hit file — intended iff an own non-merge commit (head ^main) deleted the file, or own commits touched it and
 *    none of the blobs they produced equals a recent main version of the file (a stale copy RESTORES an old blob; an
 *    intended rewrite writes a new one). Everything else is a genuine revert: the refusal stays.
 */
import type { GitRun } from '../../git-fs/smart-run.js';
import type { RevertHit } from '../../land-guard/stale-base-revert.js';

export interface DeletionVerdict { intended: RevertHit[]; genuine: RevertHit[]; lines: string[] }

const list = (git: GitRun, args: readonly string[]): string[] | null => {
  const r = git(args); return r.status === 0 ? r.stdout.split(/[\n\0]/).map(x => x.trim()).filter(Boolean) : null;
};

export function judgeDeletions(git: GitRun, o: { mainRef: string; head: string; hits: readonly RevertHit[]; historyDepth?: number }): DeletionVerdict {
  const depth = o.historyDepth ?? 30;
  const own = [o.head, `^${o.mainRef}`];
  const deleted = new Set(list(git, ['log', '--no-merges', '--diff-filter=D', '--name-only', '--no-renames', '--format=', ...own]) ?? []);
  const intended: RevertHit[] = []; const genuine: RevertHit[] = [];
  const verdict = new Map<string, boolean>();
  const judge = (file: string): boolean => {
    if (deleted.has(file)) return true;
    const ownCommits = list(git, ['log', '--no-merges', '--format=%H', ...own, '--', file]);
    if (!ownCommits?.length) return false; // the PR never touched it: the lines vanished through a stale merge
    const ownBlobs = new Set<string>();
    for (const c of ownCommits) { const b = git(['rev-parse', '--verify', '-q', `${c}:${file}`]); if (b.status === 0) ownBlobs.add(b.stdout.trim()); }
    const mainCommits = list(git, ['log', `-${depth}`, '--format=%H', o.mainRef, '--', file]) ?? [];
    for (const c of mainCommits) {
      for (const rev of [`${c}:${file}`, `${c}^:${file}`]) {
        const b = git(['rev-parse', '--verify', '-q', rev]);
        if (b.status === 0 && ownBlobs.has(b.stdout.trim())) return false; // an own commit restored an old main version
      }
    }
    return true;
  };
  for (const h of o.hits) {
    if (!verdict.has(h.file)) verdict.set(h.file, judge(h.file));
    (verdict.get(h.file) ? intended : genuine).push(h);
  }
  const files = [...new Set(intended.map(h => h.file))];
  const lines = files.map(f => `의도된 삭제: ${f} (smart-merge: ${deleted.has(f) ? 'the PR deletes this file' : 'the PR rewrites these lines — no stale copy of main'})`);
  return { intended, genuine, lines };
}
