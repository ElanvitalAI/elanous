/**
 * Public export import guard — a file the public export includes must not statically import
 * a module the export excludes. 0.2.15 shipped that break: src/decisions/proact-meter.ts
 * imported src/directives/directive-index (exclude `src/directives/directive-index*`) and the
 * export-check PWA build failed.
 *
 *   bun scripts/ci-public-export-import-gate.ts --changed-files a b …   # exit 1 on a hit · 0 when clean
 *   bun scripts/ci-public-export-import-gate.ts --pre-cut              # scan the candidate PWA tree
 *   bun scripts/ci-public-export-import-gate.ts --new-since <commit>   # what HEAD adds over that commit · 1 = new · 2 = not measured
 *
 * Only string-literal specifiers are resolved. Non-literal specifiers (createRequire with a
 * concatenated string, and the like) are counted as unseen — this check cannot see them.
 * The public PWA build itself stays on the release export-check run; it is not run here.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, resolve } from 'node:path';
import { runGitCommand } from '../src/git-fs/runner.js';
type ExportSelectors = {
  loadExportConfig: (root: string, file?: string) => { readonly include: readonly string[]; readonly exclude: readonly string[]; readonly replace: Readonly<Record<string, string>> };
  selectExportFiles: (tracked: readonly string[], config: { readonly include: readonly string[]; readonly exclude: readonly string[]; readonly replace: Readonly<Record<string, string>> }, root?: string) => string[];
};

/**
 * scripts/public-export.ts `loadExportConfig` (line 123) and `selectExportFiles` (line 140).
 * Imported on call, not at load: that module imports typescript, and a tree that has not
 * installed it must still be able to load this gate and report why it could not measure.
 */
async function exportSelectors(): Promise<ExportSelectors> {
  return import('./public-export.js');
}

export interface ExportImportHit {
  readonly file: string;
  readonly line: number;
  readonly target: string;
  readonly source?: string;
  readonly reason?: 'excluded from public export' | 'JavaScript extension resolves only to TypeScript';
}

export interface ExportImportCheck {
  readonly measured: boolean;
  readonly hits: readonly ExportImportHit[];
  readonly unseen: number;
  readonly detail?: string;
}

const CODE_FILE = /\.(?:[cm]?[jt]sx?)$/;
const FROM_CLAUSE = /\b(?:import|export)\s+(?:type\s+)?(?:[^'"\n;]*?\s+from\s+)?(['"])([^'"\n]+)\1/g;
const DYNAMIC_IMPORT = /\bimport\s*\(\s*(['"])([^'"\n]+)\1/g;
const NON_LITERAL_IMPORT = /\b(?:import|require|createRequire)\s*\(\s*(?!['"`])/g;
const PWA_TEST = /(?:^|\/)(?:__tests__|__mocks__)\/|\.(?:test|spec)\.[^.]+$/;

function trackedFiles(root: string): string[] | undefined {
  const run = runGitCommand(root, ['ls-files', '-z'], { encoding: 'utf-8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });
  if (run.status !== 0) return undefined;
  return String(run.stdout).split('\0').filter(Boolean);
}

/** Specifier resolved against the importer's directory, then mapped onto a repo-relative path. */
function resolveSpecifier(importer: string, specifier: string): string | undefined {
  if (!specifier.startsWith('.')) return undefined;
  const raw = posix.normalize(posix.join(posix.dirname(importer), specifier));
  return raw.startsWith('../') ? undefined : raw;
}

function candidatePaths(resolved: string): string[] {
  const ext = posix.extname(resolved);
  const bases = ext === '.js' || ext === '.jsx' || ext === '.mjs' || ext === '.cjs'
    ? [resolved.slice(0, -ext.length) + '.ts', resolved.slice(0, -ext.length) + '.tsx', resolved]
    : [resolved];
  const out: string[] = [];
  for (const base of bases) {
    out.push(base);
    if (!posix.extname(base)) {
      out.push(`${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.mjs`);
      out.push(posix.join(base, 'index.ts'), posix.join(base, 'index.tsx'), posix.join(base, 'index.js'));
    }
  }
  return out;
}

/**
 * Changed files that the public manifest includes, scanned for a literal import of a tracked
 * module that the same manifest leaves out. `unseen` counts non-literal import/require calls.
 */
export async function exportImportCheck(changedFiles: readonly string[] | 'pwa-cut', root: string, trackedOverride?: readonly string[]): Promise<ExportImportCheck> {
  const tracked = trackedOverride ? [...trackedOverride] : trackedFiles(root);
  if (!tracked) return { measured: false, hits: [], unseen: 0, detail: 'git ls-files failed' };
  let included: Set<string>;
  let present: Set<string>;
  let replace: Readonly<Record<string, string>> = {};
  try {
    const { loadExportConfig, selectExportFiles } = await exportSelectors();
    const config = loadExportConfig(root);
    included = new Set(selectExportFiles(tracked, config, root));
    // An import target also exists in the export when `replace` writes a public file at that path. Only targets use
    // this — a replaced private original is not shipped, so it is not scanned as an importer.
    replace = config.replace ?? {};
    present = new Set([...included, ...Object.keys(replace)]);
  } catch (error) {
    return { measured: false, hits: [], unseen: 0, detail: error instanceof Error ? error.message : 'cannot load the public export manifest' };
  }
  const trackedSet = new Set(tracked);
  const hits: ExportImportHit[] = [];
  let unseen = 0;
  const preCut = changedFiles === 'pwa-cut';
  // LAND-REPAIR-43371 (Terra must) — pre-cut also scans the replacement source `replace` writes at a public PWA path:
  // the private original is not shipped, but the replacement is, so its imports (resolved at the public path) count.
  const isPwa = (file: string): boolean => file.startsWith('apps/pwa/') && !PWA_TEST.test(file);
  const files = preCut
    ? [...new Set([...tracked.filter(isPwa), ...Object.keys(replace).filter(isPwa)])]
    : changedFiles;
  const ts = preCut ? await import('typescript') : undefined;
  for (const file of files) {
    const replacedFrom = preCut ? replace[file] : undefined;
    if ((!included.has(file) && !replacedFrom) || !CODE_FILE.test(file)) continue;
    const abs = join(root, replacedFrom ?? file);
    let text: string;
    try { text = readFileSync(abs, 'utf8'); }
    catch (error) {
      if (preCut) return { measured: false, hits, unseen, detail: `cannot read ${replacedFrom ?? file}: ${String(error)}` };
      continue;
    }
    const lines = text.split('\n');
    const seen = new Set<string>();
    const consider = (index: number, specifier: string, typeOnly = false) => {
      const resolvedSpec = resolveSpecifier(file, specifier);
      if (!resolvedSpec) return;
      const jsSuffix = preCut && /\.[cm]?jsx?$/.test(resolvedSpec);
      const target = (jsSuffix && (trackedSet.has(resolvedSpec) || present.has(resolvedSpec)))
        ? resolvedSpec
        : candidatePaths(resolvedSpec).find((candidate) => trackedSet.has(candidate) || (preCut && present.has(candidate)));
      if (!target) return;
      const wrongSuffix = jsSuffix && !typeOnly && target !== resolvedSpec;
      if (present.has(target) && !wrongSuffix) return;
      const key = `${index}\0${target}`;
      if (seen.has(key)) return;
      seen.add(key);
      const line = text.slice(0, index).split('\n').length;
      if (preCut) {
        const source = `${replacedFrom ? `[replace ${replacedFrom}] ` : ''}${lines[line - 1]!.trim()}`;
        hits.push({ file, line, target, source, reason: present.has(target) ? 'JavaScript extension resolves only to TypeScript' : 'excluded from public export' });
      } else hits.push({ file, line, target });
    };
    if (ts) {
      const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
      const visit = (node: import('typescript').Node): void => {
        if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
          const specifier = node.moduleSpecifier;
          if (specifier && ts.isStringLiteralLike(specifier)) {
            const clause = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
            const named = clause && (ts.isNamedImports(clause) || ts.isNamedExports(clause)) ? clause.elements : undefined;
            const hasDefault = ts.isImportDeclaration(node) && Boolean(node.importClause?.name);
            const typeOnly = (ts.isImportDeclaration(node) ? node.importClause?.isTypeOnly : node.isTypeOnly)
              || (!hasDefault && !!named?.length && named.every((element) => element.isTypeOnly));
            consider(specifier.getStart(tree), specifier.text, typeOnly);
          }
        } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
          || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
          const specifier = node.arguments[0];
          if (specifier && ts.isStringLiteralLike(specifier)) consider(specifier.getStart(tree), specifier.text);
          else unseen++;
        }
        ts.forEachChild(node, visit);
      };
      visit(tree);
      continue;
    }
    for (const pattern of [FROM_CLAUSE, DYNAMIC_IMPORT]) {
      pattern.lastIndex = 0;
      for (const match of text.matchAll(pattern)) consider(match.index ?? 0, match[2] ?? '');
    }
    NON_LITERAL_IMPORT.lastIndex = 0;
    unseen += [...text.matchAll(NON_LITERAL_IMPORT)].length;
  }
  return { measured: true, hits, unseen };
}

const LOADERS = { '.ts': 'ts', '.tsx': 'tsx', '.js': 'js', '.jsx': 'jsx', '.mjs': 'js', '.cjs': 'js', '.mts': 'ts', '.cts': 'ts' } as const;
const NOT_SHIPPED_CODE = /^scripts\/|\.(?:test|spec|d)\.[mc]?[tj]sx?$|(?:^|\/)(?:test|tests|__tests__|sim-world|fixtures)\//;
export interface RuntimeImport { readonly file: string; readonly target: string; readonly kind: 'static' | 'dynamic' }

/** Every runtime import of a shipped file that points outside the published list. A change can cause one without touching the importer:
 *  the imported file leaves the list. Imports used only for types are not there at run time and are not counted. */
export async function publishedRuntimeImports(root: string, trackedOverride?: readonly string[], brokenBefore: (file: string) => boolean = () => false): Promise<RuntimeImport[]> {
  const tracked = trackedOverride ? [...trackedOverride] : trackedFiles(root), { loadExportConfig, selectExportFiles } = await exportSelectors();
  if (!tracked) throw new Error('git ls-files failed');
  const config = loadExportConfig(root), replace = config.replace ?? {}, published = new Set([...selectExportFiles(tracked, config, root), ...Object.keys(replace)]), all = new Set(tracked);
  if (!published.size) throw new Error('the published list is empty');
  const readers = Object.fromEntries([...new Set(Object.values(LOADERS))].map((loader) => [loader, new Bun.Transpiler({ loader })]));
  const hits = new Map<string, RuntimeImport>();
  for (const file of published) {
    const loader = LOADERS[posix.extname(file) as keyof typeof LOADERS];
    if (!loader || NOT_SHIPPED_CODE.test(file)) continue;
    const source = replace[file] ?? file;   // what ships at this path; its imports resolve from the public path
    let imports: { readonly path: string; readonly kind: string }[];
    let text: string;
    try { text = readFileSync(join(root, source), 'utf8').replace(/^#!.*/, ''); }
    catch (error) { throw new Error(`cannot read the imports of ${source}: ${String((error as Error).message ?? error).slice(0, 200)}`); }
    try {
      imports = readers[loader]!.scanImports(text);
      // a replacement is no changed file of the other checks, so its type imports are read here too
      if (source !== file) imports.push(...[...text.matchAll(FROM_CLAUSE)].map((m) => ({ path: m[2] ?? '', kind: 'import-statement' })));
    } catch (error) { if (brokenBefore(source)) continue; throw new Error(`cannot read the imports of ${source}: ${String((error as Error).message ?? error).slice(0, 200)}`); }
    for (const found of imports) {
      const base = found.path.startsWith('@/') && file.startsWith('apps/pwa/') ? `apps/pwa/src/${found.path.slice(2)}` : resolveSpecifier(file, found.path);
      const target = base && candidatePaths(base).find((path) => all.has(path) || published.has(path));
      if (!target || published.has(target)) continue;
      const kind = found.kind === 'import-statement' ? 'static' : 'dynamic';
      if (kind === 'static' || !hits.has(`${file}\0${target}`)) hits.set(`${file}\0${target}`, { file, target, kind });
    }
  }
  return [...hits.values()];
}

/** A file whose place in the public list can hang on what it imports (scripts/public-export.ts leaves out a check of private code). */
const LISTED_BY_ITS_IMPORTS = /\.(?:test|spec|fixture)\.[cm]?[jt]sx?$|(?:^|\/)(?:sim-world|test-devices|fixtures|__fixtures__|__tests__)\//;
const LIST_FILES = /^release\/public-export|^scripts\/(?:public-export|ci-public-export-import-gate)\.ts$/;
const bareName = (path: string): string => path.replace(/\.[cm]?[jt]sx?$/, '').replace(/\/index$/, '');
/** OLD-IMPORT-NEEDS-NO-BASE: which of these imports a change could have caused. The others stand in files nobody touched, resolve to files nobody
 *  touched, and both are on or off the list by its unchanged rules alone: the base has them too, and it need not be checked out to say so. */
export async function importsToCompare(root: string, pairs: Iterable<string>, touched: ReadonlySet<string>): Promise<string[]> {
  if ([...touched].some((file) => LIST_FILES.test(file))) return [...pairs];
  const { loadExportConfig, selectExportFiles } = await exportSelectors(), config = loadExportConfig(root), names = new Set([...touched].map(bareName));
  const byRule = (file: string): boolean => selectExportFiles([file], config).length > 0;
  return [...pairs].filter((pair) => {
    const [file, target] = pair.split(' → ') as [string, string], replaced = config.replace?.[file];
    return touched.has(file) || (!!replaced && touched.has(replaced)) || names.has(bareName(target))
      || LISTED_BY_ITS_IMPORTS.test(file) || LISTED_BY_ITS_IMPORTS.test(target) || (!replaced && !byRule(file)) || byRule(target);
  });
}

/** What HEAD imports from outside the published list and `base` did not. A static import where the base had only a dynamic one is new:
 *  it breaks the public build at load. */
export async function newExportImports(root: string, base: string): Promise<string[]> {
  const git = (...args: string[]): string => {
    const run = runGitCommand(root, args, { encoding: 'utf-8', timeout: 120_000, maxBuffer: 64 * 1024 * 1024 });
    if (run.status !== 0) throw new Error(`git ${args[0]} failed: ${String(run.stderr).trim().slice(-200)}`);
    return String(run.stdout);
  };
  const changed = git('diff', '-z', '--no-renames', '--name-only', base, 'HEAD').split('\0').filter(Boolean);
  // the tree under check is staged and not committed, so what it brings is read against the working files
  const touched = new Set([...git('diff', '-z', '--no-renames', '--name-only', base).split('\0'), ...git('ls-files', '-z', '--others', '--exclude-standard').split('\0')]);
  const { loadExportConfig, selectExportFiles } = await exportSelectors();
  try { selectExportFiles(['src/any.ts'], loadExportConfig(root)); }   // HEAD's own list must be readable: that is this change's fault, not the host's
  catch (error) { return [`unreadable release/public-export.yaml: ${String((error as Error).message ?? error).slice(0, 200)}`]; }
  // the list itself changed: a file nobody touched may now import one that left it, for its types only
  const listed = changed.includes('release/public-export.yaml');
  const measure = async (tree: string, trackedList?: readonly string[]): Promise<Map<string, 'static' | 'dynamic'>> => {
    const seen = new Map<string, 'static' | 'dynamic'>();
    const read = listed ? (trackedList ? [...trackedList] : trackedFiles(tree)) : changed;
    if (!read) throw new Error('git ls-files failed');
    for (const files of ['pwa-cut', read.filter((file) => existsSync(join(tree, file)))] as const) {
      const result = await exportImportCheck(files, tree, trackedList);
      if (!result.measured) throw new Error(result.detail ?? 'not measured');
      for (const hit of result.hits) seen.set(`${hit.file} → ${hit.target}`, 'static');
    }
    // A failed read or parse of what this change brings cannot prove that no import was added. A file it left as the base has it says nothing of this
    // change (ONE-BROKEN-FILE-STOPS-NO-CHECK): one broken file on main must not stop the check of every PR.
    for (const hit of await publishedRuntimeImports(tree, trackedList, (file) => tree !== root || !touched.has(file))) if (!seen.has(`${hit.file} → ${hit.target}`)) seen.set(`${hit.file} → ${hit.target}`, hit.kind);
    return seen;
  };
  const now = await measure(root);
  if (!(await importsToCompare(root, now.keys(), new Set([...changed, ...touched]))).length) return [];
  const tmp = mkdtempSync(join(tmpdir(), 'public-imports-')), tree = join(tmp, 'base');
  let usedWorktree = false;
  try {
    let baseTracked: string[] | undefined;
    try {
      git('worktree', 'add', '--detach', tree, base);
      usedWorktree = true;
    } catch (worktreeError) {
      // Read-only common .git dirs (e.g. sandboxed worktrees) cannot register a new worktree; archive base into tmp instead.
      const listedBase = runGitCommand(root, ['ls-tree', '-r', '-z', '--name-only', base], { encoding: 'utf-8', timeout: 120_000, maxBuffer: 64 * 1024 * 1024 });
      if (listedBase.status !== 0) throw worktreeError;
      baseTracked = String(listedBase.stdout).split('\0').filter(Boolean);
      mkdirSync(tree, { recursive: true });
      const tarPath = join(tmp, 'base.tar');
      git('archive', '--format=tar', `--output=${tarPath}`, base);
      const untar = spawnSync('tar', ['-xf', tarPath, '-C', tree], { encoding: 'utf8', timeout: 120_000 });
      if (untar.status !== 0) throw new Error(`tar extract failed: ${String(untar.stderr).trim().slice(-200)}`);
    }
    const before = await measure(tree, baseTracked);
    return [...now].filter(([pair, kind]) => !before.has(pair) || (kind === 'static' && before.get(pair) === 'dynamic')).map(([pair, kind]) => `${kind} ${pair}`).sort();
  } finally {
    if (usedWorktree) runGitCommand(root, ['worktree', 'remove', '--force', tree], { encoding: 'utf-8', timeout: 60_000 });
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Gate form: 1 on a hit, 0 when clean. An unmeasured check blocks only when a changed file is included. */
export async function runPublicExportImportGate(io: { args: readonly string[]; cwd: string; log: (line: string) => void; error: (line: string) => void }): Promise<number> {
  if (io.args.includes('--pre-cut')) {
    try {
      const result = await exportImportCheck('pwa-cut', io.cwd);
      if (!result.measured) {
        io.error(`Public tree import check: could not inspect candidate: ${result.detail ?? 'unknown error'}`);
        return 1;
      }
      if (result.unseen) io.log(`Public tree import check: skipped ${result.unseen} non-literal specifiers`);
      for (const hit of result.hits) {
        io.error(`Public tree import check: ${hit.file}:${hit.line}: ${hit.source} → ${hit.target} (${hit.reason})`);
      }
      return result.hits.length ? 1 : 0;
    } catch (error) {
      io.error(`Public tree import check: could not inspect candidate: ${String(error)}`);
      return 1;
    }
  }
  const since = io.args.indexOf('--new-since');
  if (since >= 0) {
    try {
      const added = await newExportImports(io.cwd, io.args[since + 1] ?? '');
      for (const line of added) io.error(`Public tree import check: new ${line}`);
      if (!added.length) io.log('Public tree import check: measured · nothing new');
      return added.length ? 1 : 0;
    } catch (error) { io.error(`Public tree import check: not measured: ${String((error as Error).message ?? error)}`); return 2; }
  }
  const at = io.args.indexOf('--changed-files');
  const files = at >= 0 ? io.args.slice(at + 1).filter((arg) => !arg.startsWith('--')) : [];
  if (files.length === 0) return 0;
  let result: ExportImportCheck;
  try { result = await exportImportCheck(files, io.cwd); }
  catch { result = { measured: false, hits: [], unseen: 0, detail: '검사 실행 실패' }; }
  if (!result.measured) {
    let publicFiles = files;
    try {
      const { loadExportConfig, selectExportFiles } = await exportSelectors();
      publicFiles = selectExportFiles(files, loadExportConfig(io.cwd));
    } catch { publicFiles = files; }
    if (publicFiles.length === 0) { io.log('⚠ public-export-import: 못 쟀다 — 공개 대상 변경 없음'); return 0; }
    io.error(`✗ public-export-import: 못 쟀다 — 막는다(${result.detail ?? '?'})`);
    return 1;
  }
  if (result.unseen > 0) io.log(`⚠ public-export-import: 비리터럴 지정자 ${result.unseen}곳은 못 봄`);
  if (result.hits.length === 0) return 0;
  io.error(`✗ public-export-import: 공개 파일이 공개 내보내기에서 제외된 모듈을 import 한다 (${result.hits.length}곳) — 공개본 빌드가 여기서 깨진다:`);
  for (const hit of result.hits) io.error(`   ${hit.file}:${hit.line} → ${hit.target}`);
  return 1;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  void runPublicExportImportGate({ args, cwd: args.includes('--pre-cut') || args.includes('--new-since') ? process.cwd() : resolve(import.meta.dir, '..'), log: console.log, error: console.error }).then((code) => process.exit(code));
}
