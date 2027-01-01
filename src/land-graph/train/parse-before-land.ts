// MERGED-FILES-PARSE. S: #56495 was measured on 12-25 14:03, #56948 landed at 19:44 and #56495 at 04:28. Q: both had added the same check to one scene, on other lines:
// git merged them without a conflict, the names stood there twice, the file no longer parsed, and for seven hours nobody said so. A: every source file this head
// brings is parsed as it is after the merge with today's main, before it may board and once more under the merge lock.
// 세 얼굴: 관측 = the parked row's why, train.refused-at-merge / 판단 근거 = the parser's own words / 수복과 인계 = the clash repair (this head must merge main again).
import { join } from 'node:path';
import type { GitRun } from '../../git-fs/smart-run.js';
import { readJson } from '../../kit/homeostasis/ledger.js';
import { selectCommitPaths } from '../../worker/commit-file-selector.js';
import { reportTests } from './known-tests.js';

const SOURCE = /\.[cm]?[jt]sx?$/;
/** The parser's words when this source does not parse; null when it does, or when it is no source file. */
export function parseError(file: string, text: string): string | null {
  if (!SOURCE.test(file)) return null;
  try { new Bun.Transpiler({ loader: file.endsWith('x') ? 'tsx' : 'ts' }).scan(text.replace(/^#![^\n]*(?:\n|$)/, '')); return null; }
  catch (error) { const e = error as { message?: string; errors?: readonly { message?: string }[] }; return e.errors?.[0]?.message ?? e.message ?? String(error); }
}

/** The texts of these objects, in one git process: a train reads 24 PRs at a time, and a process for each file took 100 ms on a busy headquarters. null = not there. */
function blobs(git: GitRun, names: readonly string[]): (string | null)[] {
  const options = { input: names.join('\n') + '\n', encoding: 'latin1' as const };
  const read = git(['cat-file', '--batch'], options);
  if (read.status !== 0) throw new Error(`git cat-file cannot read the merged files: ${read.stderr.trim().slice(0, 160)}`);
  const all = Buffer.from(read.stdout, 'latin1'); let at = 0;
  return names.map(name => {
    const end = all.indexOf(10, at), [, kind, size] = all.toString('utf8', at, end < 0 ? at : end).split(' ');
    if (end < 0) throw new Error(`git cat-file ended before ${name}`);
    at = end + 1;
    if (kind !== 'blob') return null;   // «<name> missing»
    const text = all.toString('utf8', at, at + Number(size)); at += Number(size) + 1;
    return text;
  });
}

/** The tree of this merge; null for a conflict, which still writes a tree. An unreadable commit writes none, and that throws. */
function mergedTree(git: GitRun, main: string, head: string): string | null {
  const merged = git(['merge-tree', '--write-tree', '--no-messages', main, head]), tree = merged.stdout.split('\n')[0]!.trim();
  if (merged.status === 1 && tree) return null;
  if (merged.status !== 0 || !tree) throw new Error(`git merge-tree cannot merge ${head.slice(0, 12)}`);
  return tree;
}
function brought(git: GitRun, main: string, tree: string, kinds: 'A' | 'AM'): string[] {
  const listed = git(['diff-tree', '-r', '-z', '--no-renames', '--name-only', `--diff-filter=${kinds}`, main, tree]);
  if (listed.status !== 0) throw new Error(`git diff-tree cannot say what the merge brings: ${listed.stderr.trim().slice(0, 160)}`);
  return listed.stdout.split('\0').filter(Boolean);
}

/** ONLY-THE-WORK-IS-COMMITTED: new files of this head that no commit may hold: a log of the work folder, the key file of a running desktop app, a name with a
 *  backslash, the run folder of a scene, a dot folder at the top that main does not have. The commit steps leave them out; a head made without them (84 on 2027-01-01) still meets this door. One line each, at most three, and the count. */
export function runFilesBrought(git: GitRun, main: string, head: string, tree?: string): string[] {
  tree ??= mergedTree(git, main, head) ?? undefined;
  const files = tree ? brought(git, main, tree, 'A') : [], { excluded, paths } = selectCommitPaths(files), known = new Set(paths);
  const dots = files.filter(f => /^\.[^/]+\//.test(f) && !known.has(f));
  if (dots.length) {
    const top = git(['ls-tree', '-d', '--name-only', '-z', main]);
    if (top.status !== 0) throw new Error(`git ls-tree cannot read the top of main: ${top.stderr.trim().slice(0, 160)}`);
    const have = new Set(top.stdout.split('\0'));
    excluded.push(...dots.filter(f => !have.has(f.slice(0, f.indexOf('/')))).map(f => `${JSON.stringify(f)}: new dot folder at the top of the repository`));
  }
  return excluded.length ? [`${excluded.length} file(s) that belong to no change, take them out: ${excluded.slice(0, 3).join(' · ')}`] : [];
}

/** «file: why» for each source file `head` brings that does not parse once it is merged with `main`. What main itself cannot parse is not this head's doing.
 *  [] also for a head that conflicts (the caller names that). Throws when git cannot say. `tree` = the merge the caller has already made. */
export function brokenByMerge(git: GitRun, main: string, head: string, tree?: string): string[] {
  tree ??= mergedTree(git, main, head) ?? undefined;
  if (!tree) return [];
  const files = brought(git, main, tree, 'AM').filter(f => SOURCE.test(f) && !f.includes('\n'));
  if (!files.length) return [];
  const broken = blobs(git, files.map(f => `${tree}:${f}`)).flatMap((text, i) => {
    if (text === null) throw new Error(`the merged ${files[i]} cannot be read`);
    const why = parseError(files[i]!, text);
    return why ? [{ file: files[i]!, why }] : [];
  });
  if (!broken.length) return [];
  const before = blobs(git, broken.map(b => `${main}:${b.file}`));
  return broken.flatMap(({ file, why }, i) => before[i] !== null && parseError(file, before[i]!) ? [] : [`${file}: ${why}`]);
}

const ON_MAIN = ' does not parse on main: ';
/** The files main cannot parse now, one line each with the PR and the repair goal: `eln land train status` and the HQ screen say them. */
export function mainDoesNotParse(root: string): string[] {
  const rows = readJson<{ rows?: { testId: string; closed?: string; goalId?: string }[] }>(join(root, 'land-graph', 'known-tests.json'))?.rows ?? [];
  return rows.filter(r => !r.closed && r.testId.includes(ON_MAIN)).map(r => `Main has a broken file: ${r.testId}${r.goalId ? ` · repair ${r.goalId}` : ''}`);
}

/** The lines that make a file main cannot parse a known failure of main, with the PR that last changed it: known-tests opens one repair goal for each. */
function brokenOnMain(git: GitRun, main: string, rows: unknown): string[] {
  return (Array.isArray(rows) ? rows : []).filter((r): r is { file: string; why: string } => typeof r?.file === 'string' && typeof r?.why === 'string').map(({ file, why }) => {
    const last = git(['log', '-1', '--first-parent', '--format=%s', main, '--', file]), pr = last.status === 0 ? /\(#(\d+)\)\s*$/.exec(last.stdout.trim())?.[1] : undefined;
    return `${file}${ON_MAIN}${why} (${pr ? `brought by #${pr}` : 'the PR that brought it is not known'})`;
  });
}

/** What the receipt of a full check says of main itself. A check that names none says nothing, and nothing here stops the check. */
export function reportBrokenMain(root: string, git: GitRun, main: string, receipt: unknown, at = new Date()): void {
  const rows = (receipt as { copiesAndDeadCode?: { unparsedOnMain?: unknown } } | undefined)?.copiesAndDeadCode?.unparsedOnMain;
  if (Array.isArray(rows) && rows.length) reportTests(root, 'main-does-not-parse', at, brokenOnMain(git, main, rows), undefined, undefined, undefined, main);
}
