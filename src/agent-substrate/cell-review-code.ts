import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import type ts from 'typescript';
import { gitAt, type GitRun } from '../git-fs/smart-run.js';
import { changedFunctions } from './review-changed-functions.js';
import type { CellReviewLanding } from './cell-review-record.js';

export interface CellCodeFile { path: string; remaining: boolean; text: string; lineCount?: number; exports?: string[] }

/** List export declarations even when the landing's own lines no longer survive. */
function sourceExports(path: string, body: string): string[] {
  if (!/\.[cm]?[jt]sx?$/i.test(path)) return [];
  const compiler: typeof ts = createRequire(import.meta.url)('typescript');
  const source = compiler.createSourceFile(path, body, compiler.ScriptTarget.Latest, true);
  const result: string[] = [];
  for (const statement of source.statements) {
    if (compiler.isExportDeclaration(statement) || compiler.isExportAssignment(statement)) {
      result.push(statement.getText(source));
      continue;
    }
    if (!compiler.canHaveModifiers(statement) || !compiler.getModifiers(statement)?.some(m => m.kind === compiler.SyntaxKind.ExportKeyword)) continue;
    if (compiler.isFunctionDeclaration(statement)) result.push(statement.name?.text ?? 'default');
    else if (compiler.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (declaration.initializer && (compiler.isArrowFunction(declaration.initializer) || compiler.isFunctionExpression(declaration.initializer))) result.push(declaration.name.getText(source));
      }
    }
  }
  return result;
}
export interface CellReviewCode { files: CellCodeFile[]; hash: string }

function run(git: GitRun, args: string[]): string {
  const result = git(args);
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
  return result.stdout;
}

/** For a command that reads a cell once and has no next tick: a call may take two minutes, whatever the reader below asks for. 12-30: on HQ under load four of six reviews ended at
 *  ten seconds, in one `git log` or one `git blame`. */
export const patiently = (read: GitRun): GitRun => (args, o) => read(args, { ...o, timeoutMs: 120_000 });   // not-policy: the end of a git call that hangs
/** Build one pinned source view. Failure to read any input fails the whole measurement. */
export function measureCellCode(repo: string, mainCommit: string, landings: readonly CellReviewLanding[], read: GitRun = gitAt(repo)): CellReviewCode {
  // Every read, including existence and ancestry probes, is bounded. A timeout is
  // an unavailable measurement, never evidence that a source file was deleted.
  const git: GitRun = args => {
    const result = read(args, { timeoutMs: 10_000 });
    if (result.timedOut) throw new Error(`git ${args[0]} timed out: ${result.stderr.trim()}`);
    return result;
  };
  const main = run(git, ['rev-parse', '--verify', `${mainCommit}^{commit}`]).trim();
  const paths = new Set<string>();
  const authors = new Set<string>();
  if (!landings.length) throw new Error('no landed pull requests');
  for (const { landing } of landings) {
    const commit = run(git, ['rev-parse', '--verify', `${landing}^{commit}`]).trim();
    if (git(['merge-base', '--is-ancestor', commit, main]).status !== 0) throw new Error(`landing ${commit} is not on measured main`);
    const parents = run(git, ['rev-list', '--parents', '-n', '1', commit]).trim().split(' ').slice(1);
    const args = parents.length ? ['diff', '--name-only', '-z', parents[0]!, commit, '--'] : ['diff-tree', '--root', '--no-commit-id', '--name-only', '-r', '-z', commit];
    for (const path of run(git, args).split('\0').filter(Boolean)) paths.add(path);
    const commits = parents.length ? ['rev-list', commit, `^${parents[0]}`] : ['rev-list', commit];
    for (const hash of run(git, commits).trim().split('\n').filter(Boolean)) authors.add(hash);
  }
  const files: CellCodeFile[] = [];
  const hashFiles: CellCodeFile[] = [];
  for (const path of [...paths].sort()) {
    const object = git(['cat-file', '-e', `${main}:${path}`]);
    if (object.status !== 0) { const file = { path, remaining: false, text: '' }; files.push(file); hashFiles.push(file); continue; }
    const body = run(git, ['show', `${main}:${path}`]);
    if (body.includes('\0')) throw new Error(`binary source cannot be reviewed: ${path}`);
    const exports = sourceExports(path, body);
    const lines = body.split('\n');
    const blame = run(git, ['blame', '--line-porcelain', main, '--', path]);
    const owned: number[] = [];
    for (const line of blame.split('\n')) {
      const m = /^([0-9a-f]{40,64}) \d+ (\d+)(?: \d+)?$/.exec(line);
      if (m && authors.has(m[1]!)) owned.push(Number(m[2]));
    }
    if (!owned.length) {
      if (!body.trim()) throw new Error(`current source is empty: ${path}`);
      // Replaced landing lines still have a current implementation to review.
      files.push({ path, remaining: false, lineCount: body.split('\n').length - (body.endsWith('\n') ? 1 : 0), text: lines.map((line, i) => `${i + 1}: ${line}\n`).join(''), exports });
      hashFiles.push({ path, remaining: false, text: body, exports });
      continue;
    }
    const included = new Set<number>();
    for (const n of owned) for (let i = Math.max(1, n - 25); i <= Math.min(lines.length, n + 25); i++) included.add(i);
    // The existing function extractor accepts a unified-diff hunk for each owned line.
    const spans = changedFunctions(path, body, owned.map(n => `@@ -${n},0 +${n},1 @@\n+owned`).join('\n'));
    for (const span of spans) {
      const first = body.slice(0, span.start).split('\n').length;
      const last = body.slice(0, span.end).split('\n').length;
      for (let n = first; n <= last; n++) included.add(n);
    }
    // Hash the text and gaps, not absolute line numbers: unrelated insertions before
    // an excerpt must not age a review whose measured source is unchanged.
    let text = ''; let hashText = ''; let previous = 0;
    for (const n of [...included].sort((a, b) => a - b)) {
      if (previous && n !== previous + 1) { text += '\n...\n'; hashText += '\n...\n'; }
      text += `${n}: ${lines[n - 1] ?? ''}\n`;
      hashText += `${lines[n - 1] ?? ''}\n`; previous = n;
    }
    files.push({ path, remaining: true, text, exports, lineCount: body.split('\n').length - (body.endsWith('\n') ? 1 : 0) });
    hashFiles.push({ path, remaining: true, text: hashText, exports });
  }
  const hash = createHash('sha256').update(JSON.stringify(hashFiles)).digest('hex');
  return { files, hash };
}
