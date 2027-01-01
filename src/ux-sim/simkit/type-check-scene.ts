// Classify UX-Sim scenes that load a TypeScript type program (declared or via createProgram / tsc / tsgo)
// without misclassifying ordinary scenes (comments, assertions, or syntax-only createSourceFile/preProcessFile).
import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import ts from 'typescript';

const REPO_ROOT = resolve(import.meta.dir, '../../..');

export type TypeCheckSceneSignal = 'declared' | 'createProgram' | 'tsc' | 'tsgo';

export interface TypeCheckSceneRow {
  readonly id?: string;
  readonly module?: string;
  readonly needs?: readonly string[];
  readonly tools?: readonly string[];
  readonly typeCheck?: boolean;
  readonly typeProgram?: boolean;
}

export interface TypeCheckSceneInput {
  readonly row?: TypeCheckSceneRow;
  readonly source?: string;
  readonly modulePath?: string;
  readonly repoRoot?: string;
  readonly readFile?: (path: string) => string;
}

export interface TypeCheckSceneClassification {
  readonly isTypeCheck: boolean;
  readonly reason: TypeCheckSceneSignal | null;
  readonly signals: readonly TypeCheckSceneSignal[];
}

const DECLARED_NEEDS = new Set(['type-program', 'type-check', 'typecheck']);
const DECLARED_TOOLS = new Set(['tsc', 'tsgo']);
const SPAWN_CALLEES = new Set([
  'spawn',
  'spawnSync',
  'exec',
  'execSync',
  'execFile',
  'execFileSync',
  'fork',
]);
const TSC_CMD_RE = /(?:^|[\s/\\;|&"'])tsc(?:\.(?:js|cjs|mjs|exe))?(?=$|[\s;|&"'])/u;
const TSGO_CMD_RE = /(?:^|[\s/\\;|&"'])tsgo(?:\.(?:js|cjs|mjs|exe))?(?=$|[\s;|&"'])/u;

/** True when a pack row explicitly declares that the scene runs a type program or type checker. */
export function isDeclaredTypeCheckScene(row: TypeCheckSceneRow | undefined): boolean {
  if (!row) return false;
  if (row.typeCheck === true || row.typeProgram === true) return true;
  if (Array.isArray(row.needs) && row.needs.some((n) => DECLARED_NEEDS.has(n))) return true;
  if (Array.isArray(row.tools) && row.tools.some((t) => DECLARED_TOOLS.has(t))) return true;
  return false;
}

function calleeName(expr: ts.LeftHandSideExpression): string | null {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
  if (ts.isElementAccessExpression(expr) && ts.isStringLiteralLike(expr.argumentExpression)) {
    return expr.argumentExpression.text;
  }
  return null;
}

function isSpawnCall(expr: ts.LeftHandSideExpression): boolean {
  const name = calleeName(expr);
  if (!name) return false;
  if (SPAWN_CALLEES.has(name)) return true;
  if (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.expression) && expr.expression.text === 'Bun') {
    return name === 'spawn' || name === 'spawnSync';
  }
  return false;
}

function collectCommandSignals(node: ts.Node, found: Set<TypeCheckSceneSignal>): void {
  if (ts.isStringLiteralLike(node)) {
    if (TSC_CMD_RE.test(node.text)) found.add('tsc');
    if (TSGO_CMD_RE.test(node.text)) found.add('tsgo');
    return;
  }
  if (ts.isTemplateExpression(node)) {
    if (TSC_CMD_RE.test(node.head.text)) found.add('tsc');
    if (TSGO_CMD_RE.test(node.head.text)) found.add('tsgo');
    for (const span of node.templateSpans) {
      if (TSC_CMD_RE.test(span.literal.text)) found.add('tsc');
      if (TSGO_CMD_RE.test(span.literal.text)) found.add('tsgo');
      collectCommandSignals(span.expression, found);
    }
    return;
  }
  if (ts.isIdentifier(node)) {
    if (node.text === 'tsc') found.add('tsc');
    if (node.text === 'tsgo') found.add('tsgo');
    return;
  }
  ts.forEachChild(node, (child) => collectCommandSignals(child, found));
}

/** Inspect TypeScript/JavaScript scene source text for createProgram, tsc, or tsgo calls. */
export function classifyTypeCheckSceneSource(source: string): TypeCheckSceneClassification {
  if (!source.trim()) return { isTypeCheck: false, reason: null, signals: [] };
  const sf = ts.createSourceFile('scene.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = new Set<TypeCheckSceneSignal>();

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      if (calleeName(node.expression) === 'createProgram') {
        found.add('createProgram');
      } else if (isSpawnCall(node.expression)) {
        // Inspect the command and args arguments (first 2 args) for tsc/tsgo executables or scripts.
        for (const arg of node.arguments.slice(0, 2)) {
          collectCommandSignals(arg, found);
        }
      }
    } else if (ts.isTaggedTemplateExpression(node)) {
      const tag = node.tag;
      const isShellTag =
        (ts.isIdentifier(tag) && tag.text === '$') ||
        (ts.isPropertyAccessExpression(tag) && ts.isIdentifier(tag.expression) && tag.expression.text === 'Bun' && tag.name.text === '$');
      if (isShellTag) collectCommandSignals(node.template, found);
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  const signals = [...found];
  return { isTypeCheck: signals.length > 0, reason: signals[0] ?? null, signals };
}

/** Classify a scene by its pack row declaration and/or module source. Throws if module source cannot be read. */
export function classifyTypeCheckScene(input: TypeCheckSceneInput): TypeCheckSceneClassification {
  const signals: TypeCheckSceneSignal[] = [];
  if (isDeclaredTypeCheckScene(input.row)) signals.push('declared');

  let source = input.source;
  if (source === undefined) {
    const rawPath = input.modulePath ?? input.row?.module;
    if (rawPath) {
      const root = input.repoRoot ?? REPO_ROOT;
      const resolved = isAbsolute(rawPath) ? rawPath : resolve(root, rawPath);
      const reader = input.readFile ?? ((p: string) => readFileSync(p, 'utf8'));
      try {
        source = reader(resolved);
      } catch (error) {
        throw new Error(`could not read scene source ${resolved}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  if (source !== undefined) {
    for (const signal of classifyTypeCheckSceneSource(source).signals) {
      if (!signals.includes(signal)) signals.push(signal);
    }
  }

  return { isTypeCheck: signals.length > 0, reason: signals[0] ?? null, signals };
}

/** Boolean convenience wrapper around classifyTypeCheckScene. */
export function isTypeCheckScene(input: TypeCheckSceneInput): boolean {
  return classifyTypeCheckScene(input).isTypeCheck;
}
