import { isDeepStrictEqual } from 'node:util';
import type TypeScript from 'typescript';
import type { GitRun } from '../../git-fs/smart-run.js';
import { conflictCard, type FileConflict } from './conflict-ladder.js';
import { parseStructured } from './registry-merge.js';
import { structuredPath } from './structured-merge.js';

type Definitions = Map<string, unknown>;
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function mappingDefinitions(value: unknown, scope: string[], definitions: Definitions): void {
  if (!record(value)) return;
  for (const [key, child] of Object.entries(value)) {
    const path = [...scope, key];
    definitions.set(JSON.stringify(path), child);
    mappingDefinitions(child, path, definitions);
  }
}

function codeDefinitions(path: string, text: string, definitions: Definitions): void {
  // Load the compiler only when both sides touch the same code file.
  const ts = require('typescript') as typeof TypeScript;
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const printer = ts.createPrinter({ removeComments: true });
  const nameOf = (name: TypeScript.Node | undefined): string | undefined =>
    name && (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) ? name.text : undefined;

  function visit(node: TypeScript.Node, scope: string[]): void {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    if (ts.isModuleDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) ||
        ts.isEnumDeclaration(node) || ts.isVariableDeclaration(node)) {
      const name = nameOf(node.name);
      if (name === undefined) return;
      scope = [...scope, name];
    }
    if (scope.length && (ts.isEnumMember(node) || ts.isPropertySignature(node) || ts.isPropertyAssignment(node))) {
      const name = nameOf(node.name);
      if (name === undefined) return;
      scope = [...scope, name];
      const definition = printer.printNode(ts.EmitHint.Unspecified, node, source).replace(/[,;]$/, '');
      definitions.set(JSON.stringify(scope), definition);
    }
    ts.forEachChild(node, child => visit(child, scope));
  }
  visit(source, []);
}

function definitionsOf(path: string, text: string): Definitions | null {
  const definitions: Definitions = new Map();
  if (structuredPath(path)) {
    if (!text) return definitions;
    const parsed = parseStructured(path, text);
    if (!parsed.ok) return null;
    mappingDefinitions(parsed.v, [], definitions);
  } else {
    codeDefinitions(path, text, definitions);
  }
  return definitions;
}

/** A same-scope definition newly introduced on both sides must agree as a whole. */
function conflictingKeys(path: string, base: string, ours: string, theirs: string): string[][] {
  const b = definitionsOf(path, base);
  const o = definitionsOf(path, ours);
  const t = definitionsOf(path, theirs);
  if (!b || !o || !t) return [];
  const clashes: string[][] = [];
  for (const [key, value] of o) {
    if (b.has(key) || !t.has(key) || isDeepStrictEqual(value, t.get(key))) continue;
    const scope = JSON.parse(key) as string[];
    // Report the outermost new definition, which the author needs to reconcile as a unit.
    if (!clashes.some(parent => parent.every((name, i) => name === scope[i]))) clashes.push(scope);
  }
  return clashes;
}

/** The heading carries the keys because the writer notice quotes the first line of the card. */
export function concurrentDefinitionCard(conflicts: readonly FileConflict[]): string {
  const keys = [...new Set(conflicts.flatMap(f => f.clash?.keys ?? []))].join(', ').slice(0, 65);
  return conflictCard(`author rework for concurrent definitions (${keys})`, conflicts);
}

export type SemanticGuardResult = { ok: true; conflicts: FileConflict[] } | { ok: false; why: string };

/** Compare the inputs before merge-tree, rerere, or the LLM can erase evidence of the collision. */
export function checkConcurrentDefinitions(git: GitRun, base: string, ours: string, theirs: string): SemanticGuardResult {
  if (base === ours || base === theirs) return { ok: true, conflicts: [] };
  const changed = (ref: string) => git(['diff', '--name-status', '--no-renames', '--diff-filter=AM', '-z', base, ref, '--']);
  const o = changed(ours);
  const t = changed(theirs);
  if (o.status !== 0 || t.status !== 0) return { ok: false, why: 'semantic guard could not read changed paths' };
  const pathStatuses = (stdout: string): Map<string, string> => {
    const fields = stdout.split('\0');
    const paths = new Map<string, string>();
    for (let i = 0; i + 1 < fields.length; i += 2) paths.set(fields[i + 1]!, fields[i]!);
    return paths;
  };
  const theirsPaths = pathStatuses(t.stdout);
  const conflicts: FileConflict[] = [];
  for (const [path, status] of pathStatuses(o.stdout)) {
    if (!theirsPaths.has(path) || !(structuredPath(path) || /\.[cm]?[jt]sx?$/i.test(path))) continue;
    const read = (ref: string) => git(['show', `${ref}:${path}`]);
    const left = read(ours);
    const right = read(theirs);
    if (left.status !== 0 || right.status !== 0) return { ok: false, why: `semantic guard could not read both versions of ${path}` };
    if (left.stdout === right.stdout) continue;
    const b = status === 'A' ? null : read(base);
    if (b && b.status !== 0) return { ok: false, why: `semantic guard could not read the base version of ${path}` };
    const keys = conflictingKeys(path, b?.stdout ?? '', left.stdout, right.stdout);
    if (!keys.length) continue;
    const lines = [left.stdout, right.stdout].flatMap((text, side) => {
      const source = text.split('\n');
      const start = source.findIndex(line => keys.some(key => line.includes(key[key.length - 1]!)));
      return start < 0 ? [] : source.slice(start, start + 3).map(line => `${side === 0 ? 'PR' : 'main'}: ${line.slice(0, 160)}`);
    });
    conflicts.push({ path, text: '', hunks: [], clash: { keys: keys.map(key => `.${key.join('.')}`), lines } });
  }
  return { ok: true, conflicts };
}
