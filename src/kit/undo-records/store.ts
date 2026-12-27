import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, lstatSync, mkdirSync, readFileSync, renameSync, symlinkSync } from 'node:fs';
import { dirname, join, normalize, posix, relative, resolve } from 'node:path';
import { parse } from 'yaml';
import ts from 'typescript';
import { sealRecord } from './seal.js';
import type { Current, Measurement, Part } from './assessment.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { nexusRootDir } from '../../nexus/paths.js';
import { withFileLockSync } from '../../storage/file-lock.js';
import { readJsonlTailCached, type TailCursor } from '../incremental-tail/index.js';

/** Resolve the instance store and move the legacy directory without copying its key. */
export function undoStoreRoot(): string {
  const root = effectiveInstanceRoot(), current = resolve(root, 'undo-records'), old = resolve(nexusRootDir(), 'undo-records');
  if (current === old) return root;
  mkdirSync(root, { recursive: true });
  return withFileLockSync(join(root, '.undo-records-migration.lock'), () => {
    const stat = (path: string) => { try { return lstatSync(path); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw e; } };
    const before = stat(old), after = stat(current);
    if (before?.isDirectory() && after?.isDirectory()) throw new Error(`Undo records exist in both ${old} and ${current}`);
    if (before?.isDirectory() && !after) {
      renameSync(old, current);
      try { symlinkSync(relative(dirname(old), current), old, 'dir'); }
      catch (error) {
        if (!stat(old)) renameSync(current, old);
        throw error;
      }
    } else if (!before && after?.isDirectory()) {
      mkdirSync(dirname(old), { recursive: true });
      symlinkSync(relative(dirname(old), current), old, 'dir');
    }
    return root;
  }, { breakDeadHolder: true });
}

export type RowParts = { readonly cell: string; readonly row: string; readonly textHash: string; readonly scene: string; readonly parts: readonly Part[]; readonly at: string; readonly replaced?: readonly string[] };
export const rowTextHash = (text: string): string => createHash('sha256').update(text.trim()).digest('hex');

/** True when the text of every part of `before` is still a part of `after`: a list may grow, a promised part may not leave it. */
export const keepsParts = (before: readonly Part[], after: readonly Part[]): boolean => before.every(part => after.some(current => current.text === part.text));

const undoTailCache = new Map<string, TailCursor<unknown>>();
const strictJsonDecode = (line: string): unknown | null => (line.trim() ? JSON.parse(line) : null);

function readLines<T>(path: string): T[] {
  return readJsonlTailCached(undoTailCache, path, { decode: strictJsonDecode, decodeTrailing: strictJsonDecode }).rows.slice() as T[];
}

export function readUndoStore(stateRoot: string): { readonly records: readonly Measurement[]; readonly rows: readonly RowParts[] } {
  const dir = join(stateRoot, 'undo-records');
  return { records: readLines<Measurement>(join(dir, 'records.jsonl')), rows: readLines<RowParts>(join(dir, 'rows.jsonl')) };
}

/** Append-only measurement store. Only the measurement door calls this writer, and it seals each record; a remote worker writes nothing and has no key. */
export function writeUndoStore(stateRoot: string, rows: readonly RowParts[], records: readonly Measurement[]): void {
  const dir = join(stateRoot, 'undo-records');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (rows.length) appendFileSync(join(dir, 'rows.jsonl'), rows.map(r => JSON.stringify(sealRecord(stateRoot, r))).join('\n') + '\n', { mode: 0o600 });
  if (records.length) appendFileSync(join(dir, 'records.jsonl'), records.map(r => JSON.stringify(sealRecord(stateRoot, r))).join('\n') + '\n', { mode: 0o600 });
}

/** What a commit holds never changes, so one process reads each list, file and search of a commit once. S: a proving door stores twenty answers measured on
 *  the same main, and their scenes share most helpers. C (12-26): each answer started git anew for the whole list of main and for every file: 5 to 14 s a
 *  line at HQ, 130 s a door, and the round that stored them was cut before it opened the next door. */
const COMMITS_KEPT = 4;   // not-policy: mains one process looks at; the oldest goes first
interface CommitSeen { paths?: string[]; readonly objects: Map<string, Buffer>; readonly greps: Map<string, string[]> }
const commitsSeen = new Map<string, CommitSeen>();
function seenAt(repo: string, commit: string): CommitSeen {
  const key = `${repo}\0${commit}`; let seen = commitsSeen.get(key);
  if (!seen) { seen = { objects: new Map(), greps: new Map() }; commitsSeen.set(key, seen); if (commitsSeen.size > COMMITS_KEPT) commitsSeen.delete(commitsSeen.keys().next().value!); }
  return seen;
}

/** Hash only committed git objects; uncommitted checkout contents are never evidence. */
export function currentHashes(repo: string, commit: string, scene: string, productFiles: readonly string[], options?: { readonly omitUnreadableProducts?: boolean; /** an import of types alone runs nothing: the named file is not part of the scene */ readonly skipTypeImports?: boolean }): Current {
  if (!/^[a-f0-9]{40,64}$/u.test(commit)) throw new Error('commit must be a full object id');
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 });
  const memo = seenAt(repo, commit), paths = memo.paths ??= git('ls-tree', '-r', '--name-only', commit).split('\n').filter(Boolean);
  const tracked = new Set(paths);
  const object = (path: string) => {
    if (!tracked.has(path) || path.startsWith('/') || normalize(path).startsWith('..')) throw new Error(`missing git object: ${path}`);
    let data = memo.objects.get(path);
    if (!data) { data = execFileSync('git', ['-C', repo, 'show', `${commit}:${path}`], { stdio: ['ignore', 'pipe', 'pipe'] }); memo.objects.set(path, data); }
    return data;
  };
  const [world, id, extra] = scene.split('/');
  if (!world || !id || extra || !/^[\w-]+$/u.test(world) || !/^[\w-]+$/u.test(id)) throw new Error(`invalid scene: ${scene}`);
  const resolveSceneImport = (fromPath: string, spec: string): string | undefined => {
    if (!spec.startsWith('.')) return undefined;
    const target = posix.normalize(posix.join(posix.dirname(fromPath), spec));
    if (!target.startsWith('src/ux-sim/')) return undefined;
    const base = /\.[cm]?[jt]s$/u.test(target) ? target.replace(/\.[cm]?[jt]s$/u, '') : target;
    return [target, `${base}.ts`, `${base}.tsx`, `${base}.mts`, `${target}/index.ts`].find(p => tracked.has(p));
  };
  const grepFiles = (patterns: readonly string[], pathspecs: readonly string[]): string[] => {
    if (!patterns.length || !pathspecs.length) return [];
    const args = ['grep', '-l', '-F', ...patterns.flatMap(p => ['-e', p]), commit, '--', ...pathspecs], asked = args.join('\0'), known = memo.greps.get(asked);
    if (known) return known;
    let out = '';
    try { out = git(...args); }
    catch (error) { if ((error as { status?: number }).status !== 1) throw error; }
    const found = out.split('\n').filter(Boolean).map(p => p.slice(commit.length + 1)); memo.greps.set(asked, found);
    return found;
  };
  const matchingPacks = grepFiles([id], [`src/ux-sim/worlds/packs/${world}/`, `src/ux-sim/worlds/sim-world-${world}.yaml`]).filter(p => /\.ya?ml$/u.test(p));
  const modules = new Set<string>();
  const sceneFiles: Record<string, string> = {};
  const digest = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
  for (const pack of matchingPacks) {
    const data = parse(object(pack).toString('utf8')) as { scenarios?: { id?: string; module?: string }[] } | null;
    for (const row of data?.scenarios ?? []) if (row.id === id && row.module) {
      modules.add(row.module);
      sceneFiles[`${pack}#${id}`] = digest(JSON.stringify(row)); // the settings of this scene, not of its neighbours in the same pack
    }
  }
  // A scene its own files name: expect/<world>/<slug>.json beside sim-world/<world>/<slug>.ts, with no pack row.
  if (modules.size === 0) {
    const own = `src/ux-sim/sim-world/${world}/${id.toLowerCase()}.ts`;
    const shard = `src/ux-sim/worlds/expect/${world}/${id.toLowerCase()}.json`;
    if (tracked.has(own) && tracked.has(shard)) modules.add(own);
  }
  if (modules.size === 0) {
    const hits = grepFiles([id], ['src/ux-sim/']).filter(p => /\.[cm]?[jt]sx?$/u.test(p) && !/\.test\.[cm]?[jt]sx?$/u.test(p));
    if (hits.length) {
      const candidates = new Set(hits);
      const stems = hits.map(h => posix.basename(h).replace(/\.[cm]?[jt]sx?$/u, '')).filter(Boolean);
      for (const caller of grepFiles(stems, ['src/ux-sim/']).filter(p => /\.[cm]?[jt]sx?$/u.test(p) && !/\.test\.[cm]?[jt]sx?$/u.test(p))) candidates.add(caller);
      const packFiles = grepFiles([...candidates], [`src/ux-sim/worlds/packs/${world}/`, `src/ux-sim/worlds/sim-world-${world}.yaml`]).filter(p => /\.ya?ml$/u.test(p));
      const moduleRows = new Map<string, { pack: string; row: { id?: string; module?: string } }[]>();
      for (const pack of packFiles) {
        const data = parse(object(pack).toString('utf8')) as { scenarios?: { id?: string; module?: string }[] } | null;
        for (const row of data?.scenarios ?? []) if (row.module && candidates.has(row.module) && tracked.has(row.module)) {
          const list = moduleRows.get(row.module) ?? [];
          list.push({ pack, row });
          moduleRows.set(row.module, list);
        }
      }
      const parsed = new Map<string, ts.SourceFile>();
      const sourceOf = (filePath: string): ts.SourceFile => {
        let sf = parsed.get(filePath);
        if (!sf) { sf = ts.createSourceFile(filePath, object(filePath).toString('utf8'), ts.ScriptTarget.Latest, true); parsed.set(filePath, sf); }
        return sf;
      };
      const stringValue = (filePath: string, node: ts.Expression, seen: Set<string>): string | undefined => {
        const expr = unwrapExpr(node);
        if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return expr.text;
        if (ts.isIdentifier(expr)) {
          const key = `${filePath}#str#${expr.text}`;
          if (seen.has(key)) return undefined;
          seen.add(key);
          const decl = findLocalOrImport(filePath, expr.text);
          if (decl?.init) return stringValue(decl.filePath, decl.init, seen);
        }
        return undefined;
      };
      const unwrapExpr = (node: ts.Expression): ts.Expression => {
        let cur = node;
        while (ts.isAsExpression(cur) || ts.isSatisfiesExpression(cur) || ts.isTypeAssertionExpression(cur) || ts.isParenthesizedExpression(cur)) cur = cur.expression;
        return cur;
      };
      const findLocalOrImport = (filePath: string, name: string): { filePath: string; init?: ts.Expression } | undefined => {
        const sf = sourceOf(filePath);
        for (const stmt of sf.statements) {
          if (ts.isVariableStatement(stmt)) {
            for (const decl of stmt.declarationList.declarations) {
              if (ts.isIdentifier(decl.name) && decl.name.text === name && decl.initializer) return { filePath, init: decl.initializer };
            }
          } else if (ts.isImportDeclaration(stmt) && stmt.importClause?.namedBindings && ts.isNamedImports(stmt.importClause.namedBindings) && ts.isStringLiteral(stmt.moduleSpecifier)) {
            for (const spec of stmt.importClause.namedBindings.elements) {
              if (spec.name.text === name) {
                const target = resolveSceneImport(filePath, stmt.moduleSpecifier.text);
                if (target) return findExported(target, (spec.propertyName ?? spec.name).text);
              }
            }
          }
        }
        return undefined;
      };
      const findExported = (filePath: string, exportName: string, seen = new Set<string>()): { filePath: string; init?: ts.Expression } | undefined => {
        const key = `${filePath}#exp#${exportName}`;
        if (seen.has(key)) return undefined;
        seen.add(key);
        const sf = sourceOf(filePath);
        for (const stmt of sf.statements) {
          if (ts.isVariableStatement(stmt) && stmt.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) {
            for (const decl of stmt.declarationList.declarations) {
              if (ts.isIdentifier(decl.name) && decl.name.text === exportName && decl.initializer) return { filePath, init: decl.initializer };
            }
          } else if (ts.isExportDeclaration(stmt) && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
            for (const spec of stmt.exportClause.elements) {
              if (spec.name.text !== exportName) continue;
              const localName = (spec.propertyName ?? spec.name).text;
              if (stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
                const target = resolveSceneImport(filePath, stmt.moduleSpecifier.text);
                if (target) return findExported(target, localName, seen);
              }
              return findLocalOrImport(filePath, localName);
            }
          }
        }
        return undefined;
      };
      const exprHasSceneId = (filePath: string, node: ts.Expression, seen: Set<string>): boolean => {
        const expr = unwrapExpr(node);
        if (ts.isArrayLiteralExpression(expr)) {
          return expr.elements.some(el => ts.isSpreadElement(el) ? exprHasSceneId(filePath, el.expression, seen) : exprHasSceneId(filePath, el, seen));
        }
        if (ts.isObjectLiteralExpression(expr)) {
          for (const prop of expr.properties) {
            if (ts.isPropertyAssignment(prop) && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) && prop.name.text === 'id') {
              if (stringValue(filePath, prop.initializer, seen) === id) return true;
            } else if (ts.isShorthandPropertyAssignment(prop) && prop.name.text === 'id') {
              const decl = findLocalOrImport(filePath, 'id');
              if (decl?.init && stringValue(decl.filePath, decl.init, seen) === id) return true;
            } else if (ts.isSpreadAssignment(prop) && exprHasSceneId(filePath, prop.expression, seen)) return true;
          }
          return false;
        }
        if (ts.isIdentifier(expr)) {
          const key = `${filePath}#expr#${expr.text}`;
          if (seen.has(key)) return false;
          seen.add(key);
          const decl = findLocalOrImport(filePath, expr.text);
          return decl?.init ? exprHasSceneId(decl.filePath, decl.init, seen) : false;
        }
        if (ts.isCallExpression(expr)) {
          if (ts.isPropertyAccessExpression(expr.expression) && exprHasSceneId(filePath, expr.expression.expression, seen)) return true;
          if (expr.arguments.some(arg => exprHasSceneId(filePath, arg, seen))) return true;
        }
        return false;
      };
      for (const [mod, rows] of moduleRows) {
        const exported = findExported(mod, 'simWorldScenarios');
        if (exported?.init && exprHasSceneId(exported.filePath, exported.init, new Set())) {
          modules.add(mod);
          for (const { pack, row } of rows) sceneFiles[`${pack}#${row.id ?? mod}`] = digest(JSON.stringify(row));
        }
      }
    }
  }
  if (modules.size !== 1) throw new Error(`scene ${scene}: expected one module, found ${modules.size}`);
  const visit = (path: string): void => {
    if (sceneFiles[path]) return;
    const content = object(path);
    sceneFiles[path] = digest(content);
    const text = content.toString('utf8');
    const info = ts.preProcessFile(options?.skipTypeImports ? text.replace(/^import type\b[^;]*;/gmu, '') : text, true, true);
    for (const ref of [...info.importedFiles, ...info.referencedFiles]) {
      if (!ref.fileName.startsWith('.')) continue;
      if (!posix.normalize(posix.join(posix.dirname(path), ref.fileName)).startsWith('src/ux-sim/')) continue;
      const resolved = resolveSceneImport(path, ref.fileName);
      if (!resolved) throw new Error(`unresolved scene import: ${path} -> ${ref.fileName}`);
      visit(resolved);
    }
  };
  visit([...modules][0]!);
  const product: Record<string, string> = {};
  for (const path of [...new Set(productFiles)].sort()) {
    try { product[path] = digest(object(path)); }
    catch (error) { if (!options?.omitUnreadableProducts) throw error; }
  }
  return { sceneFiles, productFiles: product };
}
