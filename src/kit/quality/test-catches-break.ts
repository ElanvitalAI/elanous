import { chmodSync, constants, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import ts from 'typescript';

export type ChangedLine = { path: string; line: number };
export type TestCommand = { name: string; argv: string[] };
export type Result = { status: 'ok' | 'inconclusive'; effectiveBreaks: number; emptyTests: string[]; reason?: string };

// Only mutate runtime expression nodes, never comments, strings, keys or type literals.
// Parser validation is a prerequisite, not proof that a mutant is non-equivalent.
function mutate(content: string, path: string, line: number): string | undefined {
  if (!/\.(?:[cm]?[jt]sx?)$/i.test(path)) return;
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true);
  if ((source as ts.SourceFile & { parseDiagnostics: readonly unknown[] }).parseDiagnostics.length) return;
  let edit: { start: number; end: number; text: string } | undefined;
  function visit(node: ts.Node): void {
    if (edit) return;
    const start = node.getStart(source), end = node.getEnd();
    if (source.getLineAndCharacterOfPosition(start).line + 1 === line) {
      if ((node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword)
          && ts.isExpression(node) && !ts.isLiteralTypeNode(node.parent)
          && !(ts.isPropertyAssignment(node.parent) && node.parent.name === node)) {
        edit = { start, end, text: node.kind === ts.SyntaxKind.TrueKeyword ? 'false' : 'true' };
      } else if (ts.isBinaryExpression(node)) {
        const op = node.operatorToken;
        if (source.getLineAndCharacterOfPosition(op.getStart(source)).line + 1 === line &&
            (op.kind === ts.SyntaxKind.EqualsEqualsEqualsToken || op.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken)) {
          edit = { start: op.getStart(source), end: op.end, text: op.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ? '!==' : '===' };
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  if (!edit) return;
  const { start, end, text } = edit;
  const result = content.slice(0, start) + text + content.slice(end);
  const parsed = ts.createSourceFile(path, result, ts.ScriptTarget.Latest, true);
  if ((parsed as ts.SourceFile & { parseDiagnostics: readonly unknown[] }).parseDiagnostics.length) return;
  return result === content ? undefined : result;
}

// Do not preserve dependency links that can escape the disposable copy.
function checkDependencyLinks(root: string, dir = root): void {
  for (const name of readdirSync(dir)) {
    const file = join(dir, name), st = lstatSync(file);
    if (st.isDirectory()) checkDependencyLinks(root, file);
    else if (st.isSymbolicLink()) {
      const target = readlinkSync(file);
      const resolved = resolve(dirname(file), target);
      const rel = relative(root, resolved);
      if (isAbsolute(target) || rel === '..' || rel.startsWith('..' + sep))
        throw new Error('Dependency symlink escapes its copy: ' + relative(root, file));
    }
  }
}

// Dependency stores can be read-only; copied directories must be removable.
function makeDirectoriesWritable(dir: string): void {
  chmodSync(dir, 0o700);
  for (const name of readdirSync(dir)) {
    const file = join(dir, name);
    if (lstatSync(file).isDirectory()) makeDirectoriesWritable(file);
  }
}

/** Runs each supplied PR test independently against the clean tree and each changed-line mutant. */
export function testCatchesBreak(root: string, changed: ChangedLine[], tests: TestCommand[], timeoutMs = 30_000): Result {
  const original = resolve(root);
  if (!tests.length || tests.some(t => !t.name || !t.argv.length) || new Set(tests.map(t => t.name)).size !== tests.length) return { status: 'inconclusive', effectiveBreaks: 0, emptyTests: [], reason: 'Tests must be named, unique, and nonempty' };
  let temp: string;
  try { temp = mkdtempSync(join(tmpdir(), 'elanous-test-break-')); }
  catch { return { status: 'inconclusive', effectiveBreaks: 0, emptyTests: [], reason: 'Cannot create disposable copy' }; }
  const copy = join(temp, 'copy');
  try {
    // Copy dependencies, never symlink them back to the shared store. Each test starts fresh.
    const dependencyPath = join(original, 'node_modules');
    const dependencies = existsSync(dependencyPath) ? realpathSync(dependencyPath) : undefined;
    if (dependencies) checkDependencyLinks(dependencies);
    const runtime = join(temp, 'runtime');
    const reset = () => {
      rmSync(runtime, { recursive: true, force: true });
      mkdirSync(join(runtime, 'home'), { recursive: true });
      mkdirSync(join(runtime, 'tmp'), { recursive: true });
      rmSync(copy, { recursive: true, force: true });
      cpSync(original, copy, { recursive: true, mode: constants.COPYFILE_FICLONE,
        filter: p => { const name = p.split(sep).pop()!; return !['.git', 'node_modules', '.elanous', '.elanous-test'].includes(name) && !(name === '.env' || (name.startsWith('.env.') && name !== '.env.example')) && !lstatSync(p).isSymbolicLink(); } });
      if (dependencies) {
        const dest = join(copy, 'node_modules');
        cpSync(dependencies, dest, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
        makeDirectoriesWritable(dest);
      }
    };
    const run = (test: TestCommand): 'pass' | 'fail' | 'unknown' => {
      const [cmd, ...args] = test.argv;
      const r = spawnSync(cmd!, args, { cwd: copy, timeout: timeoutMs, stdio: 'pipe', env: { PATH: process.env.PATH ?? '', HOME: join(runtime, 'home'), TMPDIR: join(runtime, 'tmp'), CI: '1', NODE_ENV: 'test' } });
      const output = String(r.stdout ?? '') + String(r.stderr ?? '');
      if (r.error || r.signal || r.status === null || /(?:SyntaxError|ParseError|TypeError|ReferenceError|(?:^|\n)\s*error: (?:Unexpected|Expected)|Cannot find module|Cannot resolve)/i.test(output)) return 'unknown';
      if (r.status === 0) return 'pass';
      // A process exit or arbitrary runtime exception is not evidence of an assertion.
      return /(?:^|\n)(?:AssertionError:|error: expect\([^\n]*\)\.(?:to|not\.to))/u.test(output) ? 'fail' : 'unknown';
    };
    for (const test of tests) { reset(); if (run(test) !== 'pass') return { status: 'inconclusive', effectiveBreaks: 0, emptyTests: [], reason: `Baseline failed or could not run: ${test.name}` }; }
    const survived = new Set(tests.map(t => t.name)); let effectiveBreaks = 0;
    const seen = new Set<string>();
    for (const entry of changed) {
      const file = resolve(original, entry.path), rel = relative(original, file), key = `${rel}:${entry.line}`;
      if (isAbsolute(entry.path) || !rel || rel === '..' || rel.startsWith('..' + sep) || !Number.isInteger(entry.line) || entry.line < 1 || seen.has(key)) continue;
      seen.add(key);
      // Reject symlinked components; a mutant must never modify anything outside its copy.
      let part = original, safe = true;
      try { for (const component of rel.split(sep)) { part = join(part, component); if (lstatSync(part).isSymbolicLink()) { safe = false; break; } } } catch { safe = false; }
      if (!safe) continue;
      let content: string;
      try { content = readFileSync(file, 'utf8'); } catch { continue; }
      const mutant = mutate(content, rel, entry.line);
      if (mutant === undefined) continue;
      let killed = false;
      for (const test of tests) {
        reset(); const target = join(copy, rel);
        // Compare against the fresh copy, and verify the bytes actually written before
        // attributing a test failure to this mutation.
        try {
          if (readFileSync(target, 'utf8') !== content) return { status: 'inconclusive', effectiveBreaks, emptyTests: [], reason: `Source changed during mutation: ${rel}` };
          writeFileSync(target, mutant);
          if (readFileSync(target, 'utf8') !== mutant) return { status: 'inconclusive', effectiveBreaks, emptyTests: [], reason: `Mutation could not be verified: ${rel}` };
        } catch {
          return { status: 'inconclusive', effectiveBreaks, emptyTests: [], reason: `Mutation could not be applied: ${rel}` };
        }
        const outcome = run(test);
        if (outcome === 'unknown') return { status: 'inconclusive', effectiveBreaks, emptyTests: [], reason: `Test timed out or could not run: ${test.name}` };
        if (outcome === 'fail') { survived.delete(test.name); killed = true; }
      }
      // A surviving mutant may be equivalent or unreachable; only a test failure
      // establishes that this candidate changed observable behaviour.
      if (killed) effectiveBreaks++;
    }
    if (!effectiveBreaks) return { status: 'inconclusive', effectiveBreaks: 0, emptyTests: [], reason: 'No effective mutations' };
    return { status: 'ok', effectiveBreaks, emptyTests: [...survived] };
  } catch { return { status: 'inconclusive', effectiveBreaks: 0, emptyTests: [], reason: 'Could not prepare or execute disposable copy' }; }
  finally {
    // A failed dependency copy can leave read-only directories before reset finishes.
    const depsCopy = join(copy, 'node_modules');
    if (existsSync(depsCopy) && lstatSync(depsCopy).isDirectory()) makeDirectoriesWritable(depsCopy);
    rmSync(temp, { recursive: true, force: true });
  }
}
