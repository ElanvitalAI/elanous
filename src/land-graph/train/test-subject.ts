// TEST-GONE-ASKED-ONCE — is the file of a known red test gone from main, and by which commit?
//
// S: the merge train asks this for every open row at every tick. C: «never removed» was not kept, because an unread answer looks the same, so the whole
//    history of main was walked again each time (12-29: about 600 CPU seconds in half an hour for 35 files). A: the answer is kept on disk with the
//    commit of main it holds for. The same main = the same answer; a later main = only the commits since are read. Nothing old is ever served:
//    whether the files stand on main is asked at every tick, and what could not be read is not kept.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GitRun } from '../../git-fs/smart-run.js';
import { writeJsonAtomic } from '../../kit/homeostasis/ledger.js';

export type TestSubject = { removed: string } | { renamedTo: string } | undefined;
/** The newest commit that took the file away, and the name it got when that was a rename. */
interface Gone { readonly commit: string; readonly to?: string }
/** `found` is the newest removal in the history up to the commit `walked`. */
interface Known { readonly walked: string; readonly found: Gone | null }

/** The newest removal of each file since `from` (null = ever), all files in one walk. A file that could not be read is left out. */
function removals(files: readonly string[], from: string | null, main: string, git: GitRun): Map<string, Gone | null> {
  const log = git(['-c', 'core.quotePath=false', 'log', from ? `${from}..${main}` : main, '--diff-filter=D', '--format=%x00%H', '--name-only', '--', ...files]), said = new Map<string, Gone | null>();
  if (log.status !== 0) return said;
  const commits = new Map<string, string[]>();
  for (const block of log.stdout.split('\0').slice(1)) {
    const [commit, ...names] = block.split('\n').filter(Boolean);
    for (const name of names) commits.set(name, [...commits.get(name) ?? [], commit!]);
  }
  for (const file of files) { const gone = newest(file, commits.get(file) ?? [], git); if (gone !== undefined) said.set(file, gone); }
  return said;
}

/** A Git rename is not a removal: the record moves to the new file and stays open. undefined = could not be read. */
function newest(file: string, commits: readonly string[], git: GitRun): Gone | null | undefined {
  for (const commit of commits) {
    const change = git(['diff-tree', '--no-commit-id', '--name-status', '-r', '-M', `${commit}^`, commit]), after = git(['ls-tree', '-r', '--name-only', commit, '--', file]);
    if (change.status !== 0 || after.status !== 0) return undefined;
    const to = change.stdout.split(/\r?\n/u).map(line => line.split('\t')).find(parts => parts[0]?.startsWith('R') && parts[1] === file && /\.test\.[cm]?[jt]sx?$/.test(parts[2] ?? ''))?.[2];
    if (to || !after.stdout.trim()) return { commit, ...(to ? { to } : {}) };
  }
  return null;
}

/** A file outside the repository (a test somebody ran from /tmp) is no question for git: one such name would spoil the answer for all. */
const fileOf = (testId: string): string | undefined => /^((?![/:])(?!(?:\S*\/)?\.\.\/)\S+\.test\.[cm]?[jt]sx?) > /.exec(testId)?.[1];
const FILES_A_CALL = 500;   // not-policy: far below the longest command line of either system

/** One reader for a tick over `testIds`. The caller holds the lock of the known tests, so nobody else writes the file. */
export function testSubjects(root: string, git: GitRun, testIds: readonly string[]) {
  const path = join(root, 'land-graph', 'known-test-subjects.json');
  let kept: Record<string, Known> = {};
  try { if (existsSync(path)) kept = (JSON.parse(readFileSync(path, 'utf8')) as { files?: Record<string, Known> }).files ?? {}; } catch { /* unreadable = walked again */ }
  const files = [...new Set(testIds.flatMap(id => fileOf(id) ?? []))], next: Record<string, Known> = {};
  const head = files.length ? git(['rev-parse', '--verify', '-q', 'origin/main^{commit}']) : undefined, main = head?.status === 0 ? head.stdout.trim() : '';
  // Which of them stand on this main is asked anew every time, for all in one call.
  let stands: Set<string> | null = main ? new Set() : null;
  for (let i = 0; stands && i < files.length; i += FILES_A_CALL) {
    const some = git(['ls-tree', '-r', '--name-only', main, '--', ...files.slice(i, i + FILES_A_CALL)]);
    if (some.status !== 0) stands = null; else for (const f of some.stdout.split('\n')) if (f) stands.add(f);
  }
  for (const file of files) if (kept[file]) next[file] = kept[file]!;
  // Files whose answer holds for the same commit are walked together: usually one short walk for all, and a whole one for the new ones.
  const since = new Map<string | null, string[]>();
  for (const file of files) if (stands && !stands.has(file) && kept[file]?.walked !== main) { const at = kept[file]?.walked ?? null; since.set(at, [...since.get(at) ?? [], file]); }
  for (const [at, group] of since) {
    const from = at && git(['merge-base', '--is-ancestor', at, main]).status === 0 ? at : null;
    for (let i = 0; i < group.length; i += FILES_A_CALL)
      for (const [file, gone] of removals(group.slice(i, i + FILES_A_CALL), from, main, git)) next[file] = { walked: main, found: gone ?? (from ? kept[file]!.found : null) };
  }
  if (JSON.stringify(next) !== JSON.stringify(kept)) writeJsonAtomic(path, { files: next });
  return (testId: string): TestSubject => {
    const file = fileOf(testId), known = file && stands && !stands.has(file) ? next[file] : undefined;
    if (!known || known.walked !== main || !known.found) return undefined;
    return known.found.to ? { renamedTo: known.found.to + testId.slice(file!.length) } : { removed: known.found.commit };
  };
}
