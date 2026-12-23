/**
 * UNDEFINED-NAMES-BEFORE-LANDING (0.4.25): a line that uses a name defined nowhere always stops when it runs. The type check runs after landing,
 * so #49903 reached its last read with two of them: a merge of main had dropped two import lines, and its scenes replaced the ports around them.
 * Only the files this change touched are read, each alone, without its imports (0.1 s for a middle PR, 2 s for the largest of 722 on 12-23).
 * Only a name the change itself brought counts, and only where it runs: a missing type name stops nothing and stays with the check after landing.
 * A check that breaks or takes over 10 s says «not measured» and holds nothing.
 *
 *   bun scripts/ratchets/undefined-names.ts [--base <ref>]   # diff = merge-base(RATCHET_BASE_REF | ELANOUS_GATE_BASE_SHA | origin/main, HEAD) .. worktree
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import ts from 'typescript';

export const ROOT = join(import.meta.dir, '..', '..');
const SCOPES = ['src/', 'scripts/', 'apps/', 'test/', 'bin/'];
const LIMIT_MS = 10_000;
/** 2304 no such name · 2552 no such name, did you mean … · 18004 no such name in `{ name }`. */
const CODES = new Set([2304, 2552, 18004]);
/** What Bun, Node and CommonJS put in scope without an import. The files are read without their type packages. */
const AMBIENT = 'declare var process: any, Buffer: any, Bun: any, HTMLRewriter: any, require: any, module: any, exports: any, __dirname: any, __filename: any, global: any, setImmediate: any, clearImmediate: any;';

export interface UndefinedName { readonly file: string; readonly line: number; readonly name: string }

function runs(sf: ts.SourceFile, pos: number): boolean {
  let at: ts.Node = sf;
  for (let next: ts.Node | undefined = sf; next; next = ts.forEachChild(at, c => (c.getStart(sf) <= pos && pos < c.getEnd() ? c : undefined))) at = next;
  for (let n: ts.Node | undefined = at; n; n = n.parent) {
    if (ts.isTypeNode(n) && !(ts.isExpressionWithTypeArguments(n) && ts.isHeritageClause(n.parent) && ts.isClassLike(n.parent.parent) && n.parent.token === ts.SyntaxKind.ExtendsKeyword)) return false;
    if (ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n) || ts.isTypeParameterDeclaration(n)) return false;
    if (ts.canHaveModifiers(n) && ts.getModifiers(n)?.some(m => m.kind === ts.SyntaxKind.DeclareKeyword)) return false;
  }
  return true;
}

/** Names that run and are defined neither in their own file nor by the language. `files` = path → text. */
export function undefinedNames(files: ReadonlyMap<string, string>): UndefinedName[] {
  if (files.size === 0) return [];
  const at = (rel: string): string => `/pr/${rel}`, own = new Map([...files].map(([rel, text]) => [at(rel), text]));
  own.set('/pr/__ambient.d.ts', AMBIENT);
  const lib = dirname(ts.getDefaultLibFilePath({})), libFile = join(lib, 'lib.esnext.full.d.ts');
  const options: ts.CompilerOptions = {
    noResolve: true, noEmit: true, skipLibCheck: true, types: [], jsx: ts.JsxEmit.Preserve, lib: ['lib.esnext.full.d.ts'],
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleDetection: ts.ModuleDetectionKind.Force,
  };
  const read = (name: string): string | undefined => own.get(name) ?? ts.sys.readFile(name);
  const program = ts.createProgram([...own.keys()], options, {
    getSourceFile: (name, target) => { const text = read(name); return text === undefined ? undefined : ts.createSourceFile(name, text, target, true); },
    getDefaultLibFileName: () => libFile, getDefaultLibLocation: () => lib, writeFile: () => {}, getCurrentDirectory: () => '/pr',
    getCanonicalFileName: name => name, useCaseSensitiveFileNames: () => true, getNewLine: () => '\n',
    fileExists: name => own.has(name) || ts.sys.fileExists(name), readFile: read,
  });
  const out: UndefinedName[] = [];
  for (const rel of files.keys()) {
    const sf = program.getSourceFile(at(rel));
    if (!sf) continue;
    // `typeof name` asks whether it is there, so the file that asks expects it to be missing.
    const asked = new Set<string>(), visit = (n: ts.Node): void => { if (ts.isTypeOfExpression(n) && ts.isIdentifier(n.expression)) asked.add(n.expression.text); ts.forEachChild(n, visit); };
    visit(sf);
    for (const d of program.getSemanticDiagnostics(sf)) {
      if (!CODES.has(d.code) || d.start === undefined || !runs(sf, d.start)) continue;
      const name = sf.text.slice(d.start, d.start + (d.length ?? 0));
      if (!asked.has(name)) out.push({ file: rel, line: sf.getLineAndCharacterOfPosition(d.start).line + 1, name });
    }
  }
  return out;
}

/** The undefined names this change brought: one its file already had on the base is not counted. */
export function newUndefinedNames(cwd: string, ref: string): UndefinedName[] {
  const git = (...a: string[]): string => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });
  const main = git('rev-parse', '--verify', '--end-of-options', `${ref === 'origin/main' ? 'refs/remotes/origin/main' : ref}^{commit}`).trim();
  const base = git('merge-base', main, 'HEAD').trim();
  const changed = git('diff', '--name-only', '-z', '--diff-filter=d', base, '--', ...SCOPES).split('\0')
    .filter(f => /\.[cm]?tsx?$/u.test(f) && !/\.d\.[cm]?ts$/u.test(f) && existsSync(join(cwd, f)));
  const now = undefinedNames(new Map(changed.map(f => [f, readFileSync(join(cwd, f), 'utf8')])));
  if (now.length === 0) return [];
  const old = new Map<string, string>();
  for (const f of new Set(now.map(n => n.file))) { try { old.set(f, git('show', `${base}:${f}`)); } catch { /* a new file had none */ } }
  const had = new Set(undefinedNames(old).map(n => `${n.file} ${n.name}`));
  return now.filter(n => !had.has(`${n.file} ${n.name}`));
}

/** 1 only for a name that was found. The reading itself runs in a child, so a broken or slow one is «not measured». */
export function runUndefinedNamesGate(
  opts: { readonly cwd?: string; readonly base?: string; readonly limitMs?: number; readonly log?: (m: string) => void } = {},
): number {
  const log = opts.log ?? ((m: string) => console.log(m)), cwd = opts.cwd ?? ROOT;
  const ref = opts.base ?? process.env.RATCHET_BASE_REF ?? process.env.ELANOUS_GATE_BASE_SHA ?? 'origin/main';
  const child = spawnSync(process.execPath, [import.meta.path, '--scan', cwd, ref], { encoding: 'utf8', timeout: opts.limitMs ?? LIMIT_MS, maxBuffer: 16 * 1024 * 1024 });
  let found: UndefinedName[];
  try { found = JSON.parse(child.stdout) as UndefinedName[]; if (child.status !== 0 || !Array.isArray(found)) throw new Error('no answer'); } catch {
    const why = child.error?.message ?? child.stderr?.trim().split('\n').filter(l => /rror/u.test(l)).at(-1) ?? `exit ${child.status}`;
    log(`undefined-names: not measured, holds nothing (${why.slice(0, 200)})`);
    return 0;
  }
  if (found.length === 0) { log('undefined-names: ok (this change brings no name that is defined nowhere)'); return 0; }
  log(`undefined-names: ${found.length} name(s) this change uses are defined nowhere. The line stops when it runs: import or define the name.`);
  for (const n of found) log(`  ${n.file}:${n.line}  ${n.name}`);
  return 1;
}

if (import.meta.main) {
  if (process.argv[2] === '--scan') console.log(JSON.stringify(newUndefinedNames(process.argv[3]!, process.argv[4]!)));
  else { const i = process.argv.indexOf('--base'); process.exit(runUndefinedNamesGate(i > 0 ? { base: process.argv[i + 1]! } : {})); }
}
