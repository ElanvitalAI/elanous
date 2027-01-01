/**
 * WAIT-LINES-NEED-REASON guard (0.4.25 · MAIN-RED-WAVE-534):
 * Every newly added or modified wait line (`sleep`, `Bun.sleep`, `sleepSync`, `sleepMs`, `delay`, `Atomics.wait`,
 * `new Promise(...setTimeout...)`, or shell `sleep`) in product code must carry a one-line reason comment
 * (inline `// why` or on the immediately preceding line / enclosing statement).
 * Legacy unchanged wait lines are left untouched.
 *
 *   bun scripts/ratchets/wait-lines-reason.ts                 # diff = merge-base(RATCHET_BASE_REF | ELANOUS_GATE_BASE_SHA | origin/main, HEAD) .. worktree
 *   bun scripts/ratchets/wait-lines-reason.ts --base <ref>
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { SIM_WORLD_DIRS } from './resource-facts-literals.js';

export const ROOT = join(import.meta.dir, '..', '..');
export const SCOPES = ['src/', 'scripts/', 'apps/'] as const;

const TS_JS_EXT = /\.[cm]?[jt]sx?$/iu;
const SHELL_EXT = /\.(?:sh|bash|zsh)$/iu;
const WAIT_CALLEES = new Set(['sleep', 'sleepSync', 'sleepMs', 'delay']);

export interface WaitLineOffender {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

export function exempt(rel: string): boolean {
  if (!SCOPES.some(s => rel.startsWith(s))) return true;
  if (!TS_JS_EXT.test(rel) && !SHELL_EXT.test(rel)) return true;
  if (/\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(rel) || /\.d\.ts$/u.test(rel)) return true;
  if (/(^|\/)(?:fixtures|__fixtures__|testdata)\//u.test(rel)) return true;
  if (SIM_WORLD_DIRS.some(d => rel.startsWith(d))) return true;
  return false;
}

interface CommentSpan {
  readonly startLine: number;
  readonly endLine: number;
  readonly hasText: boolean;
  readonly isLineLeading: boolean;
}

interface WaitScanMatch extends WaitLineOffender {
  readonly endLine: number;
}

function commentBodyHasText(raw: string): boolean {
  const body = raw
    .replace(/^\/\//u, '')
    .replace(/^\/\*/u, '')
    .replace(/\*\/$/u, '')
    .replace(/^\s*\*/gmu, '')
    .trim();
  return /\S/u.test(body);
}

function collectComments(source: string, sf: ts.SourceFile): CommentSpan[] {
  const spans: CommentSpan[] = [];
  const seen = new Set<number>();
  // Comments are read around the tokens of the parsed file. A bare scanner takes the text after a template's first substitution for code,
  // loses its place at the closing backtick, and misses every reason below it.
  const add = (ranges: readonly ts.CommentRange[] | undefined): void => {
    for (const { pos: start, end } of ranges ?? []) {
      if (seen.has(start)) continue;
      seen.add(start);
      const startLine = sf.getLineAndCharacterOfPosition(start).line + 1;
      const endLine = sf.getLineAndCharacterOfPosition(Math.max(start, end - 1)).line + 1;
      const lineStart = sf.getPositionOfLineAndCharacter(startLine - 1, 0);
      const isLineLeading = !/\S/u.test(source.slice(lineStart, start));
      spans.push({ startLine, endLine, hasText: commentBodyHasText(source.slice(start, end)), isLineLeading });
    }
  };
  const visit = (node: ts.Node): void => {
    const children = node.getChildren(sf);
    if (children.length > 0) { children.forEach(visit); return; }
    if (node.kind === ts.SyntaxKind.JsxText) return;
    add(ts.getLeadingCommentRanges(source, node.getFullStart()));
    // after a JSX tag or `{…}` comes text the reader sees, not a comment
    if (!(ts.SyntaxKind[node.parent?.kind ?? 0] ?? '').startsWith('Jsx')) add(ts.getTrailingCommentRanges(source, node.getEnd()));
  };
  visit(sf);
  return spans;
}

function isPromiseExecutorSetTimeout(node: ts.CallExpression): boolean {
  if (!ts.isIdentifier(node.expression) || node.expression.text !== 'setTimeout') return false;
  let cur: ts.Node | undefined = node.parent;
  while (cur) {
    if (ts.isNewExpression(cur) && ts.isIdentifier(cur.expression) && cur.expression.text === 'Promise') {
      return true;
    }
    cur = cur.parent;
  }
  return false;
}

function isWaitCall(node: ts.CallExpression): boolean {
  const expr = node.expression;
  if (ts.isIdentifier(expr) && WAIT_CALLEES.has(expr.text)) return true;
  if (ts.isPropertyAccessExpression(expr)) {
    if (WAIT_CALLEES.has(expr.name.text)) return true;
    if (ts.isIdentifier(expr.expression) && expr.expression.text === 'Atomics' && expr.name.text === 'wait') return true;
  }
  return isPromiseExecutorSetTimeout(node);
}

function enclosingStatement(node: ts.Node): ts.Node | undefined {
  let cur: ts.Node | undefined = node;
  while (cur && !ts.isSourceFile(cur)) {
    if (ts.isStatement(cur)) return cur;
    cur = cur.parent;
  }
  return undefined;
}

function lineHasReason(
  callStartLine: number,
  callEndLine: number,
  stmtStartLine: number | undefined,
  comments: readonly CommentSpan[],
): boolean {
  for (const c of comments) {
    if (!c.hasText) continue;
    // Inline comment on the wait call itself (including inside a multiline call) or spanning its start line.
    if (c.startLine >= callStartLine && c.endLine <= callEndLine) return true;
    if (c.startLine <= callStartLine && c.endLine >= callStartLine) return true;
    // Leading comment-only line immediately preceding the call or its enclosing statement.
    if (c.isLineLeading && c.endLine === callStartLine - 1) return true;
    if (c.isLineLeading && stmtStartLine !== undefined && c.endLine === stmtStartLine - 1) return true;
  }
  return false;
}

function scanTsWaitMatches(source: string, file: string): WaitScanMatch[] {
  if (!/\b(?:sleep|sleepSync|sleepMs|delay|Atomics|setTimeout)\b/u.test(source)) return [];
  const kind = file.endsWith('.tsx') || file.endsWith('.jsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const comments = collectComments(source, sf);
  const lines = source.split('\n');
  const seenLines = new Set<number>();
  const out: WaitScanMatch[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isWaitCall(node)) {
      const lineNum = sf.getLineAndCharacterOfPosition(node.expression.getStart(sf)).line + 1;
      const endLine = Math.max(
        lineNum,
        sf.getLineAndCharacterOfPosition(Math.max(node.getStart(sf), node.getEnd() - 1)).line + 1,
      );
      if (!seenLines.has(lineNum)) {
        const stmt = enclosingStatement(node);
        const stmtStartLine = stmt ? sf.getLineAndCharacterOfPosition(stmt.getStart(sf)).line + 1 : undefined;
        if (!lineHasReason(lineNum, endLine, stmtStartLine, comments)) {
          seenLines.add(lineNum);
          out.push({ file, line: lineNum, endLine, text: (lines[lineNum - 1] ?? '').trim().slice(0, 160) });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** Scan one TS/JS source and return 1-based lines of wait calls that lack a reason comment. */
export function scanTsWaitLinesWithoutReason(source: string, file: string): WaitLineOffender[] {
  return scanTsWaitMatches(source, file).map(({ file: f, line, text }) => ({ file: f, line, text }));
}

const SHELL_LEAD_KEYWORDS = new Set(['if', 'while', 'until', 'then', 'do', 'else', 'elif', '!', 'command', 'exec', 'time']);

function scanShellWaitMatches(source: string, file: string): WaitScanMatch[] {
  if (!/\bsleep\b/u.test(source)) return [];
  const lines = source.split('\n');
  const leadingCommentLines = new Set<number>();
  const inlineCommentLines = new Set<number>();
  const calls: Array<{ readonly line: number; readonly endLine: number }> = [];

  let line = 1;
  let lineHasCode = false;
  let atCommandStart = true;
  let afterTime = false;
  let afterCommand = false;
  let pendingSleepLine: number | null = null;
  let i = 0;

  while (i < source.length) {
    const ch = source[i]!;
    if (ch === '\n') {
      line++;
      lineHasCode = false;
      atCommandStart = true;
      afterTime = false;
      afterCommand = false;
      pendingSleepLine = null;
      i++;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      i++;
      continue;
    }
    if (ch === '\\' && source[i + 1] === '\n') {
      line++;
      i += 2;
      continue;
    }
    if (ch === '#') {
      const isShebang = line === 1 && !lineHasCode && source[i + 1] === '!';
      const start = i + 1;
      while (i < source.length && source[i] !== '\n') i++;
      if (!isShebang && /\S/u.test(source.slice(start, i))) {
        inlineCommentLines.add(line);
        if (!lineHasCode) leadingCommentLines.add(line);
      }
      continue;
    }
    if (ch === ';' || ch === '&' || ch === '|' || ch === '(' || ch === ')' || ch === '{' || ch === '}') {
      lineHasCode = true;
      pendingSleepLine = null;
      afterTime = false;
      afterCommand = false;
      atCommandStart = ch !== ')';
      i++;
      continue;
    }

    // Read one shell word, respecting single quotes, double quotes, and backslash escapes.
    lineHasCode = true;
    const wordStartLine = line;
    let word = '';
    let hasQuotes = false;
    while (i < source.length) {
      const c = source[i]!;
      if (c === '\n' || c === ' ' || c === '\t' || c === '\r' || c === ';' || c === '&' || c === '|' || c === '(' || c === ')' || c === '{' || c === '}') {
        break;
      }
      if (c === '\\') {
        if (source[i + 1] === '\n') {
          line++;
          i += 2;
          continue;
        }
        if (i + 1 < source.length) {
          word += source[i + 1]!;
          i += 2;
          continue;
        }
        i++;
        continue;
      }
      if (c === "'") {
        hasQuotes = true;
        i++;
        while (i < source.length && source[i] !== "'") {
          if (source[i] === '\n') line++;
          i++;
        }
        if (i < source.length) i++;
        continue;
      }
      if (c === '"') {
        hasQuotes = true;
        i++;
        while (i < source.length && source[i] !== '"') {
          if (source[i] === '\\' && i + 1 < source.length) {
            if (source[i + 1] === '\n') line++;
            i += 2;
            continue;
          }
          if (source[i] === '\n') line++;
          i++;
        }
        if (i < source.length) i++;
        continue;
      }
      word += c;
      i++;
    }

    if (pendingSleepLine !== null) {
      calls.push({ line: pendingSleepLine, endLine: line });
      pendingSleepLine = null;
      atCommandStart = false;
    } else if (atCommandStart) {
      const timeOption = afterTime && !hasQuotes && word === '-p';
      const commandOption = afterCommand && !hasQuotes && word === '--';
      afterTime = !hasQuotes && word === 'time';
      afterCommand = !hasQuotes && word === 'command';
      if (timeOption || commandOption || (!hasQuotes && SHELL_LEAD_KEYWORDS.has(word))) {
        atCommandStart = true;
      } else if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(word)) {
        atCommandStart = true;
      } else if (!hasQuotes && word === 'sleep') {
        pendingSleepLine = wordStartLine;
        atCommandStart = false;
      } else {
        atCommandStart = false;
      }
    }
  }

  const out: WaitScanMatch[] = [];
  for (const call of calls) {
    const hasReason = inlineCommentLines.has(call.line) || leadingCommentLines.has(call.line - 1);
    if (!hasReason) {
      out.push({ file, line: call.line, endLine: call.endLine, text: (lines[call.line - 1] ?? '').trim().slice(0, 160) });
    }
  }
  return out;
}

/** Scan one shell script and return 1-based lines of `sleep` invocations that lack a `# reason` comment. */
export function scanShellWaitLinesWithoutReason(source: string, file: string): WaitLineOffender[] {
  return scanShellWaitMatches(source, file).map(({ file: f, line, text }) => ({ file: f, line, text }));
}

interface DiffFile {
  readonly addedLines: Set<number>;
  readonly syntheticLines: Map<number, string>;
}

function parseDiffAddedLines(diff: string): Map<string, DiffFile> {
  const files = new Map<string, DiffFile>();
  let current: string | null = null;
  let line = 0;

  const getEntry = (file: string): DiffFile => {
    let entry = files.get(file);
    if (!entry) {
      entry = { addedLines: new Set(), syntheticLines: new Map() };
      files.set(file, entry);
    }
    return entry;
  };

  for (const raw of diff.split('\n')) {
    if (raw.startsWith('+++ ')) {
      const p = raw.slice(4).trim();
      current = p === '/dev/null' ? null : p.replace(/^b\//u, '');
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(raw);
    if (hunk) {
      line = Number(hunk[1]);
      continue;
    }
    if (!current || raw.startsWith('---')) continue;
    if (raw.startsWith('+')) {
      const entry = getEntry(current);
      entry.addedLines.add(line);
      entry.syntheticLines.set(line, raw.slice(1));
      line++;
    } else if (raw.startsWith(' ')) {
      const entry = getEntry(current);
      entry.syntheticLines.set(line, raw.slice(1));
      line++;
    }
  }
  return files;
}

function buildSyntheticSource(syntheticLines: ReadonlyMap<number, string>): string {
  const maxLine = Math.max(0, ...syntheticLines.keys());
  const arr: string[] = [];
  for (let i = 1; i <= maxLine; i++) {
    arr.push(syntheticLines.get(i) ?? '');
  }
  return arr.join('\n');
}

/** Pure/repo-aware: check added/modified lines in a unified diff for wait calls without a reason comment. */
export function findWaitLinesWithoutReason(
  diff: string,
  opts: { readonly cwd?: string } = {},
): WaitLineOffender[] {
  const parsed = parseDiffAddedLines(diff);
  const out: WaitLineOffender[] = [];
  for (const [file, info] of parsed.entries()) {
    if (exempt(file) || info.addedLines.size === 0) continue;
    const diskPath = opts.cwd ? join(opts.cwd, file) : null;
    const source = diskPath && existsSync(diskPath)
      ? readFileSync(diskPath, 'utf8')
      : buildSyntheticSource(info.syntheticLines);
    const matches = SHELL_EXT.test(file)
      ? scanShellWaitMatches(source, file)
      : scanTsWaitMatches(source, file);
    for (const m of matches) {
      for (let ln = m.line; ln <= m.endLine; ln++) {
        if (info.addedLines.has(ln)) {
          out.push({ file: m.file, line: m.line, text: m.text });
          break;
        }
      }
    }
  }
  return out;
}

export function runWaitLinesReasonGate(
  opts: { readonly cwd?: string; readonly base?: string; readonly diff?: string; readonly log?: (m: string) => void } = {},
): number {
  const cwd = opts.cwd ?? ROOT;
  const log = opts.log ?? ((m: string) => console.log(m));
  let diffText = opts.diff;
  let baseLabel = 'synthetic';

  if (diffText === undefined) {
    const git = (...a: string[]) =>
      execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
    let base: string;
    const ref = opts.base ?? process.env.RATCHET_BASE_REF ?? process.env.ELANOUS_GATE_BASE_SHA ?? 'origin/main';
    try {
      const main = git('rev-parse', '--verify', '--end-of-options', `${ref === 'origin/main' ? 'refs/remotes/origin/main' : ref}^{commit}`).trim();
      base = git('merge-base', main, 'HEAD').trim();
    } catch (err) {
      const detail = err instanceof Error ? err.message.split('\n')[0] : String(err);
      log(`wait-lines-reason: failed to resolve base "${ref}" or compute merge-base with HEAD (${detail})`);
      return 1;
    }
    baseLabel = base.slice(0, 10);
    diffText = git('diff', '--unified=0', '--no-color', '--no-ext-diff', base, '--', ...SCOPES);
  }

  const bad = findWaitLinesWithoutReason(diffText, opts.diff === undefined ? { cwd } : {});
  if (bad.length === 0) {
    log(`wait-lines-reason: ok (no new wait line without reason since ${baseLabel})`);
    return 0;
  }
  log(`wait-lines-reason: ${bad.length} new/modified wait line(s) without a reason comment (add // <why> on the line or above it):`);
  for (const b of bad) log(`  ${b.file}:${b.line}  ${b.text}`);
  return 1;
}

if (import.meta.main) {
  const i = process.argv.indexOf('--base');
  process.exit(runWaitLinesReasonGate(i > 0 ? { base: process.argv[i + 1]! } : {}));
}
