// FU-MAIN-87ECA479CDEC9D165472 — RECOVERY test failure DBA7C5A5C9245C7F61FC-153: identity resolution against main tests
// Reproduce-first evidence. The failure row id is sha256(['test', testId, testId]) (failure-inbox recordFailure, fed by
// known-test-repair). The scene proves that formula through the REAL recordFailure in a fake state root, then hashes
// test identities in a pinned main tree. Unreadable or dynamic declarations make absence unmeasured.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TARGET = 'DBA7C5A5C9245C7F61FC';
const FIXTURE = 'src/fixture/sample.test.ts > sample > fails';
const FIXTURE_HASH = 'D4A17A15EF98C11A8018'; // computed independently (python hashlib)
const repo = join(dirname(fileURLToPath(import.meta.url)), '../../../..');

function calleeKind(expr: ts.LeftHandSideExpression): 'describe' | 'test' | 'it' | null {
  if (ts.isIdentifier(expr)) {
    return expr.text === 'describe' || expr.text === 'test' || expr.text === 'it' ? expr.text : null;
  }
  if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr) || ts.isCallExpression(expr) || ts.isTaggedTemplateExpression(expr)) {
    return calleeKind(ts.isTaggedTemplateExpression(expr) ? expr.tag : expr.expression);
  }
  return null;
}

function literalText(expr: ts.Expression | undefined): string | null {
  if (!expr) return null;
  return ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr) ? expr.text : null;
}

function parseIdentities(file: string, src: string): { names: string[]; unmeasured: boolean } {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, false);
  const out = [file + ' > # Unhandled error between tests'];
  const diagnostics = (sf as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics;
  let unmeasured = !diagnostics || diagnostics.length > 0;
  const hasEach = (expr: ts.Expression): boolean => {
    if (ts.isPropertyAccessExpression(expr)) return expr.name.text === 'each' || hasEach(expr.expression);
    if (ts.isElementAccessExpression(expr)) return true;
    if (ts.isCallExpression(expr)) return hasEach(expr.expression);
    if (ts.isTaggedTemplateExpression(expr)) return true;
    return false;
  };
  const visit = (node: ts.Node, stack: string[]) => {
    if (ts.isCallExpression(node)) {
      const kind = calleeKind(node.expression);
      const title = literalText(node.arguments[0]);
      if (kind && (title === null || hasEach(node.expression))) unmeasured = true;
      if (kind && title !== null && !hasEach(node.expression)) {
        const full = [...stack, title].join(' > ');
        out.push(full, file + ' > ' + full, title, file + ' > ' + title);
        if (kind === 'describe') {
          const nextStack = [...stack, title];
          for (const arg of node.arguments.slice(1)) visit(arg, nextStack);
          return;
        }
      }
    }
    ts.forEachChild(node, child => visit(child, stack));
  };
  visit(sf, []);
  return { names: out, unmeasured };
}

export function identities(file: string, src: string): string[] { return parseIdentities(file, src).names; }

const hashIdentity = (s: string) => createHash('sha256').update(JSON.stringify(['test', s, s])).digest('hex').slice(0, 20).toUpperCase();

export function scanRepoTests(
  repoRoot: string,
  files: readonly string[],
  target: string,
  readFile: (absPath: string) => string = absPath => readFileSync(absPath, 'utf8'),
) {
  let tried = 0;
  const hits: string[] = [];
  const unmeasured: string[] = [];
  const unreadable: Array<{ file: string; error: string }> = [];
  for (const file of files) {
    let src = '';
    try {
      src = readFile(join(repoRoot, file));
    } catch (err) {
      unreadable.push({ file, error: err instanceof Error ? err.message : String(err) });
      continue;
    }
    const parsed = parseIdentities(file, src);
    if (parsed.unmeasured) unmeasured.push(file);
    for (const name of parsed.names) {
      tried++;
      if (hashIdentity(name) === target) hits.push(name);
    }
  }
  return { tried, hits, unreadable, unmeasured };
}

export function makeScenario(repo: string, minFiles = 1000): SimWorldScenario {
  return {
    id: 'FU-MAIN-87ECA479CDEC9D165472',
    title: "RECOVERY test failure DBA7C5A5C9245C7F61FC-153: identity resolution against main tests",
    async run(ctx) {
      // 1) The real failure inbox mints a test failure id as sha256(['test', id, id]) prefix + '-' + row index.
      const id = recordFailure(FIXTURE, { kind: 'test', ref: FIXTURE, by: 'sim' }, ctx.universeRoot, 1_800_000_000_000);
      ctx.recorder.event('fixture-failure', { id });
      if (id !== FIXTURE_HASH + '-0') return simWorldFailure(`fixture id ${id} != ${FIXTURE_HASH}-0`, 'identity formula drifted');
      if (failures(ctx.universeRoot).length !== 1) return simWorldFailure('fixture row count != 1', 'inbox did not persist one row');

      // 2) Self-check AST parsing (parens in strings/comments) and read-error reporting.
      const parsed = identities('sample.test.ts', "describe('a )', () => { test('b', () => {}); /* ) */ test('c', () => {}); });");
      if (!parsed.includes('sample.test.ts > a ) > b') || !parsed.includes('sample.test.ts > a ) > c')) {
        return simWorldFailure(`AST parser missed nested test under paren string: ${parsed.join(', ')}`, 'parser regression');
      }
      const commented = identities('sample.test.ts', "// describe('fake', () => { test('fake2', () => {}); });");
      if (commented.some(name => name.includes('fake'))) {
        return simWorldFailure(`AST parser matched commented test: ${commented.join(', ')}`, 'comment regression');
      }
      const probeReadErr = scanRepoTests(repo, ['a.test.ts', 'b.test.ts'], TARGET, absPath => {
        if (absPath.endsWith('b.test.ts')) throw new Error('EACCES');
        return "test('ok', () => {});";
      });
      if (probeReadErr.unreadable.length !== 1 || probeReadErr.unreadable[0]?.file !== 'b.test.ts') {
        return simWorldFailure('unreadable test file was silently ignored', 'read-error reporting regression');
      }

      // Resolve once: both listing and contents come from the same immutable tree.
      const git = (args: string[], input?: string) => execFileSync('git', args, {
        cwd: repo, input, maxBuffer: 1 << 28,
      });
      const commit = git(['rev-parse', '--verify', 'refs/remotes/origin/main^{commit}']).toString('utf8').trim();
      const files = git(['ls-tree', '-r', '-z', '--name-only', commit]).toString('utf8').split('\0')
        .filter(file => /\.test\.(?:ts|tsx|mjs)$/.test(file));
      if (files.some(file => file.includes('\n'))) return simWorldFailure('test path contains newline', 'main scan unmeasured');
      const objects = git(['cat-file', '--batch'], files.map(file => `${commit}:${file}\n`).join(''));
      const contents = new Map<string, string>();
      let offset = 0;
      for (const file of files) {
        const end = objects.indexOf(10, offset);
        if (end < 0) return simWorldFailure(`missing object header: ${file}`, 'main scan unmeasured');
        const header = objects.subarray(offset, end).toString('utf8');
        const match = /^[0-9a-f]+ blob (\d+)$/.exec(header);
        if (!match) return simWorldFailure(`invalid object header: ${file}`, 'main scan unmeasured');
        const size = Number(match[1]);
        offset = end + 1;
        if (!Number.isSafeInteger(size) || offset + size >= objects.length || objects[offset + size] !== 10) {
          return simWorldFailure(`truncated object: ${file}`, 'main scan unmeasured');
        }
        contents.set(join(repo, file), objects.subarray(offset, offset + size).toString('utf8'));
        offset += size + 1;
      }
      const { tried, hits, unreadable, unmeasured } = scanRepoTests(repo, files, TARGET, path => {
        const source = contents.get(path);
        if (source === undefined) throw new Error('missing main object');
        return source;
      });
      ctx.recorder.event('main-scan', { commit, files: files.length, tried, hits, unreadable: unreadable.length, unmeasured });
      if (files.length < minFiles) return simWorldFailure(`only ${files.length} test files listed`, 'main scan too small to be evidence');
      if (unreadable.length > 0) {
        return simWorldFailure(
          `unreadable test files (${unreadable.length}): ${unreadable.slice(0, 5).map(u => u.file).join(', ')}`,
          'cannot assert absence when tracked test files fail to read',
        );
      }
      if (unmeasured.length > 0) return simWorldFailure(`unresolved declarations (${unmeasured.length}): ${unmeasured.slice(0, 5).join(', ')}`, 'main scan unmeasured');
      if (hits.length !== 0) return simWorldFailure(`main declares ${hits.join(' | ')}`, 'failing identity exists on main — run it');
      return { ok: true };
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [makeScenario(repo)];
