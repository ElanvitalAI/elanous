import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { hostHome } from '../kit/tsc-radius/live.js';
import { dirname, join, relative, resolve, sep } from 'node:path';
import type * as TS from 'typescript';
import tsApi from './lazy-typescript.js';
import { debug } from '../debug/log.js';

type GraphFiles = {
  blobScans?: { blobs: Map<string, string>; scans: Map<string, FileScan> };
  readonly receiptScope?: boolean;
  readFile?: (path: string) => string;
  listFiles?: (cwd: string) => string[];
};

function sourceFiles(cwd: string): string[] {
  const files: string[] = [];
  for (const root of ['apps/pwa/src', 'src']) {
    const walk = (dir: string): void => {
      let entries;
      try { entries = readdirSync(join(cwd, dir), { withFileTypes: true }); }
      catch { return; }
      for (const entry of entries) {
        const path = `${dir}/${entry.name}`;
        if (entry.isDirectory() && !['node_modules', '.next'].includes(entry.name)) walk(path);
        else if (entry.isFile() && /\.(?:ts|tsx|js)$/.test(path)) files.push(path);
      }
    };
    walk(root);
  }
  return files;
}

const IMPORT_SPECIFIER = /\b(?:import|export)\s+(?:[^;'"]*?\s+from\s*)?['"]((?:\.|@\/)[^'"]+)['"]|\bimport\s*\(\s*['"]((?:\.|@\/)[^'"]+)['"]\s*\)/g;

/** Repo-relative file candidates a relative import specifier (already joined to its importer's directory) can resolve to. */
export function importCandidates(base: string): string[] {
  return /\.js$/.test(base)
    // A real .js file wins over a same-named .ts source (the actual resolution order).
    ? [base, base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx'), `${base.slice(0, -3)}/index.ts`, `${base.slice(0, -3)}/index.tsx`, `${base.slice(0, -3)}/index.js`]
    : /\.tsx?$/.test(base) ? [base] : [base + '.ts', base + '.tsx', base + '.js', base + '/index.ts', base + '/index.tsx', base + '/index.js'];
}

/** PWA source entrypoints and the transitive relative imports they resolve inside repository src/. */
export function pwaReachableSrcFiles(cwd: string, { readFile = (path) => readFileSync(path, 'utf8'), listFiles = sourceFiles }: GraphFiles = {}): Set<string> {
  const root = resolve(cwd);
  const available = new Set(listFiles(cwd).map((file) => file.replaceAll('\\', '/').replace(/^\.\//, '')));
  const reached = new Set<string>();
  const visited = new Set<string>();
  // Keep in sync with apps/pwa/tsconfig.json: tests and test-only devices have
  // their own test runner and are not Next build type-check roots.
  const queue = [...available].filter((file) => /^apps\/pwa\/src\/.*\.tsx?$/.test(file)
    && !/\.(?:test|spec)\.tsx?$/.test(file) && !file.startsWith('apps/pwa/src/test-devices/'));
  while (queue.length) {
    const file = queue.pop()!;
    if (visited.has(file)) continue;
    visited.add(file);
    if (file.startsWith('src/')) reached.add(file);
    let content: string;
    try { content = readFile(join(root, file)); }
    catch { continue; }
    for (const match of content.matchAll(IMPORT_SPECIFIER)) {
      const specifier = match[1] ?? match[2];
      if (!specifier) continue;
      const target = specifier.startsWith('@/') && file.startsWith('apps/pwa/')
        ? resolve(root, 'apps/pwa/src', specifier.slice(2))
        : resolve(root, dirname(file), specifier);
      const base = relative(root, target).split(sep).join('/');
      if (!base.startsWith('src/') && !base.startsWith('apps/pwa/src/')) continue;
      const candidates = importCandidates(base);
      const resolved = candidates.find((candidate) => available.has(candidate));
      if (resolved) {
        if (!visited.has(resolved)) queue.push(resolved);
      } else if (base.startsWith('src/')) {
        // An import of a deleted src file must still trigger the build that reports it.
        for (const candidate of candidates) reached.add(candidate);
      }
    }
  }
  return reached;
}

/** Value imports in the PWA bundle, including reachable test devices and src dependencies. */
export function pwaValueSpecifiers(file: string, content: string): string[] {
  const source = tsApi.createSourceFile(file, content, tsApi.ScriptTarget.Latest, true,
    file.endsWith('.tsx') ? tsApi.ScriptKind.TSX : tsApi.ScriptKind.TS);
  const result: string[] = [];
  const visit = (node: TS.Node): void => {
    let value: TS.Expression | undefined;
    if (tsApi.isImportDeclaration(node)) {
      const clause = node.importClause;
      if (!clause?.isTypeOnly && !(clause && !clause.name && clause.namedBindings && tsApi.isNamedImports(clause.namedBindings)
        && clause.namedBindings.elements.length > 0 && clause.namedBindings.elements.every((item) => item.isTypeOnly))) value = node.moduleSpecifier;
    } else if (tsApi.isExportDeclaration(node)) {
      if (!node.isTypeOnly && !(node.exportClause && tsApi.isNamedExports(node.exportClause)
        && node.exportClause.elements.length > 0 && node.exportClause.elements.every((item) => item.isTypeOnly))) value = node.moduleSpecifier;
    } else if (tsApi.isCallExpression(node) && node.expression.kind === tsApi.SyntaxKind.ImportKeyword) value = node.arguments[0];
    if (value && (tsApi.isStringLiteral(value) || tsApi.isNoSubstitutionTemplateLiteral(value))
      && (value.text.startsWith('./') || value.text.startsWith('../') || value.text.startsWith('@/'))) result.push(value.text);
    tsApi.forEachChild(node, visit);
  };
  visit(source);
  return result;
}

export function bundledPwaSrcImports(cwd: string): { file: string; specifier: string }[] {
  const root = resolve(cwd);
  const available = new Set(sourceFiles(root));
  const queue = [...available].filter((file) => /^apps\/pwa\/src\/.*\.tsx?$/.test(file)
    && !/\.(?:test|spec)\.tsx?$/.test(file) && !file.startsWith('apps/pwa/src/test-devices/'));
  const visited = new Set<string>();
  const found: { file: string; specifier: string }[] = [];
  while (queue.length) {
    const file = queue.pop()!;
    if (visited.has(file)) continue;
    visited.add(file);
    for (const specifier of pwaValueSpecifiers(file, readFileSync(join(root, file), 'utf8'))) {
      if (file.startsWith('src/')) found.push({ file, specifier });
      const target = specifier.startsWith('@/') && file.startsWith('apps/pwa/')
        ? resolve(root, 'apps/pwa/src', specifier.slice(2)) : resolve(root, dirname(file), specifier);
      const base = relative(root, target).split(sep).join('/').replace(/\.js$/, '');
      if (!base.startsWith('src/') && !base.startsWith('apps/pwa/src/')) continue;
      const resolved = [base, ...importCandidates(base)].find((candidate) => available.has(candidate));
      if (resolved && !visited.has(resolved)) queue.push(resolved);
    }
  }
  return found;
}

export type AffectedRoots = { roots: Set<string>; typeImporters?: Set<string>; receiptScope?: true; failure?: undefined } | { roots?: undefined; failure: string };

function astImportSpecifiers(source: TS.SourceFile): { imports: string[]; ignoredDynamic: number; failure?: string } {
  const parseError = (source as TS.SourceFile & { parseDiagnostics?: readonly TS.Diagnostic[] }).parseDiagnostics?.[0];
  if (parseError) return { imports: [], ignoredDynamic: 0, failure: `${source.fileName} AST 파싱 실패: ${tsApi.flattenDiagnosticMessageText(parseError.messageText, ' ')}` };
  const imports: string[] = [];
  let ignoredDynamic = 0;
  const literal = (node: TS.Node | undefined): string | undefined => node && (tsApi.isStringLiteral(node) || tsApi.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined;
  const visit = (node: TS.Node): void => {
    if (tsApi.isImportDeclaration(node) || tsApi.isExportDeclaration(node)) {
      const specifier = literal(node.moduleSpecifier);
      if (specifier) imports.push(specifier);
    } else if (tsApi.isImportEqualsDeclaration(node) && tsApi.isExternalModuleReference(node.moduleReference)) {
      const specifier = literal(node.moduleReference.expression);
      if (specifier) imports.push(specifier);
    } else if (tsApi.isImportTypeNode(node) && tsApi.isLiteralTypeNode(node.argument)) {
      const specifier = literal(node.argument.literal);
      if (specifier) imports.push(specifier);
    } else if (tsApi.isCallExpression(node) && (node.expression.kind === tsApi.SyntaxKind.ImportKeyword
      || (tsApi.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      const specifier = literal(node.arguments[0]);
      if (specifier) imports.push(specifier);
      else ignoredDynamic += 1;
    }
    tsApi.forEachChild(node, visit);
  };
  visit(source);
  return { imports, ignoredDynamic };
}

function reExportSpecifiers(source: TS.SourceFile): string[] {
  const importedLocals = new Map<string, string>();
  for (const statement of source.statements) {
    if (!tsApi.isImportDeclaration(statement) || !tsApi.isStringLiteral(statement.moduleSpecifier)) continue;
    const from = statement.moduleSpecifier.text;
    const clause = statement.importClause;
    if (clause?.name) importedLocals.set(clause.name.text, from);
    const bindings = clause?.namedBindings;
    if (bindings && tsApi.isNamespaceImport(bindings)) importedLocals.set(bindings.name.text, from);
    if (bindings && tsApi.isNamedImports(bindings)) {
      for (const element of bindings.elements) importedLocals.set(element.name.text, from);
    }
  }
  const specifiers: string[] = [];
  for (const statement of source.statements) {
    if (tsApi.isExportDeclaration(statement)) {
      if (statement.moduleSpecifier && tsApi.isStringLiteral(statement.moduleSpecifier)) specifiers.push(statement.moduleSpecifier.text);
      else if (statement.exportClause && tsApi.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) {
          const from = importedLocals.get((element.propertyName ?? element.name).text);
          if (from) specifiers.push(from);
        }
      }
    } else if (tsApi.isExportAssignment(statement) && tsApi.isIdentifier(statement.expression)) {
      const from = importedLocals.get(statement.expression.text);
      if (from) specifiers.push(from);
    }
  }
  return specifiers;
}

/**
 * Declarations visible without an import edge must enter every scoped program: .d.ts · global scripts · `declare global` ·
 * `declare module 'package'`. A RELATIVE module augmentation (`declare module './x.js'`) is not global — it only matters to programs
 * that load ./x.js, so it is returned by `relativeAugmentations` and added only then (TSC-RADIUS 12-04: src/self-implement/seams.ts
 * and src/task-agent/live-moves.ts were roots of EVERY affected program and dragged the 2,034-file tangle into a 13-file change).
 */
export function suppliesAmbientTypes(source: TS.SourceFile): boolean {
  if (source.fileName.endsWith('.d.ts') || !tsApi.isExternalModule(source)) return true;
  const visit = (node: TS.Node): boolean => {
    if (tsApi.isModuleDeclaration(node) && (node.name.text === 'global' || (tsApi.isStringLiteral(node.name) && !node.name.text.startsWith('.')))) return true;
    return tsApi.forEachChild(node, visit) ?? false;
  };
  return visit(source);
}

/** Specifiers of `declare module './relative'` augmentations in a module. */
export function relativeAugmentations(source: TS.SourceFile): string[] {
  const out: string[] = [];
  const visit = (node: TS.Node): void => {
    if (tsApi.isModuleDeclaration(node) && tsApi.isStringLiteral(node.name) && node.name.text.startsWith('.')) out.push(node.name.text);
    tsApi.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

function gateTypeScriptSources(cwd: string, receiptScope = false): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    // A partial directory walk is not a valid affected-root measurement: an
    // unreadable subtree may contain the only importer of a changed file.
    const entries = readdirSync(join(cwd, dir), { withFileTypes: true });
    for (const entry of entries) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory() && entry.name !== 'node_modules' && !entry.name.startsWith('.')) walk(path);
      else if (entry.isFile() && (receiptScope ? /\.tsx?$/u : /\.ts$/u).test(path)) files.push(path);
    }
  };
  for (const root of ['src', 'scripts', 'test', ...(receiptScope ? ['apps/pwa/src'] : [])]) {
    // An optional include glob may match no directory in a fixture. Only a
    // confirmed ENOENT is empty; permission/I/O errors must fail closed.
    try { statSync(join(cwd, root)); }
    catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw cause;
    }
    walk(root);
  }
  return files;
}

/**
 * Changed .ts files plus the listed files that import one of them directly (one reverse-import step).
 * Every changed file and every listed file must be readable — an unreadable file could be a hidden importer, so the
 * result is a failure the caller turns into a full-program run, never a smaller root set.
 */
export type FileScan = { imports: string[]; ignoredDynamic: number; ambient: boolean; augmentations: string[]; reexports: string[] };
// Per host (account home, not $HOME): the remote safe-bun wrapper gives each gate run a throwaway $HOME — see hostHome().
function scanCachePath(): string { return process.env.ELANOUS_IMPORT_SCAN_CACHE ?? join(hostHome(), '.cache', 'elanous-import-scan', 'v1.json'); }
export function loadScanCache(suffix = ''): Map<string, FileScan> {
  try { return new Map(Object.entries(JSON.parse(readFileSync(scanCachePath() + suffix, 'utf8')) as Record<string, FileScan>)); }
  catch { return new Map(); }
}
export function saveScanCache(cache: Map<string, FileScan>, suffix = ''): void {
  try {
    const path = scanCachePath() + suffix;
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}`;
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(cache)));
    renameSync(tmp, path);
  } catch { /* a cache write failure only costs the next run a cold scan */ }
}

export function reverseImportAffectedRoots(cwd: string, changed: ReadonlySet<string>, files: GraphFiles = {}, typeChanges?: ReadonlySet<string>): AffectedRoots {
  const { readFile = (path: string) => readFileSync(path, 'utf8'), listFiles = root => gateTypeScriptSources(root, files.receiptScope) } = files;
  const cacheEnabled = !files.readFile && !files.listFiles && process.env.ELANOUS_IMPORT_SCAN_CACHE !== '0';
  const root = resolve(cwd);
  const normalize = (file: string): string => file.replaceAll('\\', '/').replace(/^\.\//, '');
  const read = (file: string): string | { failure: string } => {
    try { return readFile(join(root, file)); }
    catch (cause) { return { failure: `${file} 을 읽지 못했다: ${cause instanceof Error ? cause.message : String(cause)}` }; }
  };
  let listed: string[];
  try { listed = listFiles(cwd).map(normalize); }
  catch (cause) { return { failure: `소스 목록을 읽지 못했다: ${cause instanceof Error ? cause.message : String(cause)}` }; }
  const available = new Set(listed);
  // a non-source file's existence (the `.cjs` / `.mjs` leaf check): the injected reader answers for a synthetic tree, the disk otherwise
  const fileExists = (rel: string): boolean => {
    if (files.readFile) { try { readFile(join(root, rel)); return true; } catch { return false; } }
    return existsSync(join(root, rel));
  };
  const targets = new Set([...changed].map(normalize));
  for (const file of targets) {
    const content = read(file);
    if (typeof content !== 'string') return content;
  }
  // Executable modules must have a provable reverse closure. For test
  // edits, include their static importers and literal path references.
  const requireStatic = files.receiptScope && [...targets].some(file => !/\.test\.tsx?$/u.test(file));
  const importsByFile = new Map<string, Set<string>>();
  const barrelsByTarget = new Map<string, Set<string>>();
  const ambientRoots = new Set<string>();
  const augmentersByTarget = new Map<string, Set<string>>();
  const augmentedBy = new Map<string, Set<string>>();
  let ignoredDynamic = 0;
  // UNREAD-IS-NOT-OVERLAP (12-24): main missed a file for an hour (HQ-TICKS-FIT-THEIR-TIME.ts), and every PR cut in that hour was «unread» against all
  // others. An import that names nothing in either tree ties no two changes together, unless one of the two wrote it: that one stays unread.
  const peers = files.blobScans && typeChanges ? new Set([...typeChanges].map(normalize)) : undefined;
  const missing = (file: string): { ignored: true } | { unresolved: true } => peers && !targets.has(file) && !peers.has(file) ? { ignored: true } : { unresolved: true };
  const resolveImport = (file: string, specifier: string): { target?: string; ignored?: true; unresolved?: true } => {
    const pwaAlias = files.receiptScope && file.startsWith('apps/pwa/src/') && specifier.startsWith('@/');
    if (!pwaAlias && !specifier.startsWith('.')) return { ignored: true };
    const targetPath = pwaAlias ? resolve(root, 'apps/pwa/src', specifier.slice(2)) : resolve(root, dirname(file), specifier);
    const base = relative(root, targetPath).split(sep).join('/');
    // The gate's tsconfig includes these roots. A relative import outside them
    // cannot lead back to a changed gate source; asset imports are not TS
    // source edges either. Treat non-code assets as leaves before trying
    // candidates, even if a similarly named TypeScript file exists.
    if (!(files.receiptScope ? /^(?:src|scripts|test|apps\/pwa\/src)\//u : /^(?:src|scripts|test)\//u).test(base) || /\.(?:css|json|ya?ml|svg|png|jpg|jpeg|webp|wasm|md|txt|html|jsonl|tsv|csv)$/.test(base)) return { ignored: true };
    // CHANGED-TSC-FULL-FALLBACK-IMPORT (OP 12-17 05:0x · P0): `./x.cjs` / `./x.mjs` resolves (TS module resolution) to a same-named
    // `.cts` / `.mts` source when there is one — that is the edge; with none it is a JavaScript leaf (its types come from a sibling
    // `.d.cts` / `.d.mts`, which a changed-file plan sends to the whole program by itself). Before, `./win-powershell-child.cjs`
    // (#46982) had no candidate → «리터럴 import … 해석 실패» → every PR's changed-tsc fell back to the full program (~27 GB).
    // r1: a leaf only when the JavaScript file really exists — a missing `./gone.cjs` is unresolved (whole program · «doubt → full»).
    if (/\.[cm]js$/u.test(base)) {
      const tsSource = base.replace(/\.([cm])js$/u, '.$1ts');
      if (available.has(tsSource)) return { target: tsSource };
      return fileExists(base) ? { ignored: true } : files.receiptScope ? { ignored: true } : missing(file);
    }
    const target = importCandidates(base).find((candidate) => available.has(candidate));
    // A missing literal in receipt scope has no edge to any of the existing
    // modified files. The compiler still diagnoses broken imports.
    return target ? { target } : files.receiptScope ? { ignored: true } : missing(file);
  };
  // TSC-RADIUS: the AST scan of ~18k files took 17–21 s per PR (aws1/aws2 12-04). Real runs (no injected readFile/listFiles) reuse a
  // per-host scan cache keyed by sha1(path ⊕ content) — a PR changes a handful of files, so the rest are hits.
  const scanCache = cacheEnabled ? loadScanCache() : undefined;
  let scanCacheDirty = false;
  // Only this tree's entries are written back — the file stays the size of one repository (no count limit to tune).
  const scanUsed = new Map<string, FileScan>();
  for (const file of listed) {
    const content = read(file);
    if (typeof content !== 'string') return content;
    const key = scanCache ? createHash('sha1').update(file).update('\0').update(content).digest('hex') : '';
    const blob = files.blobScans?.blobs.get(file);
    let scan = blob ? files.blobScans?.scans.get(blob) : scanCache?.get(key);
    if (!scan) {
      let source: TS.SourceFile;
      try { source = tsApi.createSourceFile(file, content, tsApi.ScriptTarget.Latest, true); }
      catch (cause) { return { failure: `${file} AST 파싱 실패: ${cause instanceof Error ? cause.message : String(cause)}` }; }
      const scanned = astImportSpecifiers(source);
      if (scanned.failure) return { failure: scanned.failure };
      scan = { imports: scanned.imports, ignoredDynamic: scanned.ignoredDynamic, ambient: suppliesAmbientTypes(source), augmentations: relativeAugmentations(source), reexports: reExportSpecifiers(source) };
      if (blob) files.blobScans?.scans.set(blob, scan);
      if (scanCache) { scanCache.set(key, scan); scanCacheDirty = true; }
    }
    if (scanCache) scanUsed.set(key, scan);
    const scanned = scan;
    if (scan.ambient) ambientRoots.add(file);
    ignoredDynamic += scanned.ignoredDynamic;
    const imports = new Set<string>();
    for (const specifier of scanned.imports) {
      const resolved = resolveImport(file, specifier);
      if (resolved.unresolved) return { failure: `${file} 의 리터럴 import ${specifier} 해석 실패` };
      if (resolved.target) imports.add(resolved.target);
    }
    importsByFile.set(file, imports);
    for (const specifier of scan.augmentations) {
      const resolved = resolveImport(file, specifier);
      if (resolved.unresolved) return { failure: `${file} 의 리터럴 module augmentation ${specifier} 해석 실패` };
      if (!resolved.target) continue;
      augmentersByTarget.set(resolved.target, new Set([...(augmentersByTarget.get(resolved.target) ?? []), file]));
      augmentedBy.set(file, new Set([...(augmentedBy.get(file) ?? []), resolved.target]));
    }
    for (const specifier of scan.reexports) {
      const resolved = resolveImport(file, specifier);
      if (resolved.unresolved) return { failure: `${file} 의 리터럴 re-export ${specifier} 해석 실패` };
      if (!resolved.target) continue;
      const barrels = barrelsByTarget.get(resolved.target) ?? new Set<string>();
      barrels.add(file);
      barrelsByTarget.set(resolved.target, barrels);
    }
  }
  if (scanCache && (scanCacheDirty || scanUsed.size !== scanCache.size)) saveScanCache(scanUsed);
  if (requireStatic && ignoredDynamic) return { failure: 'nonliteral imports prevent a receipt scope' };
  if (files.receiptScope) {
    if ([...targets].some(file => ambientRoots.has(file) || augmentedBy.has(file))) return { failure: 'ambient change prevents a receipt scope' };
    const roots = new Set(targets);
    const importers = new Map<string, Set<string>>();
    for (const [file, imports] of importsByFile) {
      for (const target of imports) {
        const reverse = importers.get(target) ?? new Set<string>();
        reverse.add(file);
        importers.set(target, reverse);
      }
    }
    for (const file of roots) for (const importer of importers.get(file) ?? []) roots.add(importer);
    return { roots, receiptScope: true };
  }
  if (ignoredDynamic) debug.log('typecheck.gate', 'nonliteral-import-ignored', { count: ignoredDynamic });
  // A changed export can break an importer through any number of re-export
  // barrels. Walk that chain to a fixed point, then include direct importers
  // of each barrel. The visited set also terminates circular barrels.
  // A changed augmentation changes the augmented module's shape for its importers: seed the augmented module too.
  const seeds = new Set(targets);
  for (const file of targets) for (const augmented of augmentedBy.get(file) ?? []) seeds.add(augmented);
  const importersOf = (initial: ReadonlySet<string>): Set<string> => {
    const exported = new Set(initial);
    const queue = [...initial];
    while (queue.length) {
      const target = queue.pop()!;
      for (const barrel of barrelsByTarget.get(target) ?? []) {
        if (exported.has(barrel)) continue;
        exported.add(barrel);
        queue.push(barrel);
      }
    }
    const importers = new Set(exported);
    for (const [file, imports] of importsByFile) {
      if ([...imports].some((target) => exported.has(target))) importers.add(file);
    }
    return importers;
  };
  // Compare the two affected sets before adding ambient support files common to every compilation.
  if (files.blobScans && typeChanges) {
    const peer = new Set(typeChanges);
    for (const file of typeChanges) for (const target of augmentedBy.get(file) ?? []) peer.add(target);
    return { roots: importersOf(seeds), typeImporters: importersOf(peer) };
  }
  const roots = new Set([...importersOf(seeds), ...ambientRoots]);
  // A relative augmentation enters the program only when the program loads the module it augments (forward closure of the roots ⊕
  // the augmenters added so far, to a fixed point) — otherwise the program would see the module without its augmented members.
  if (augmentersByTarget.size) {
    const reached = new Set<string>();
    const walk = [...roots];
    while (walk.length) {
      const file = walk.pop()!;
      if (reached.has(file)) continue;
      reached.add(file);
      for (const next of importsByFile.get(file) ?? []) if (!reached.has(next)) walk.push(next);
      for (const augmenter of augmentersByTarget.get(file) ?? []) if (!reached.has(augmenter)) { roots.add(augmenter); walk.push(augmenter); }
    }
  }
  return typeChanges?.size ? { roots, typeImporters: importersOf(typeChanges) } : { roots };
}
