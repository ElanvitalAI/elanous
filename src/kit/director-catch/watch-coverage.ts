import ts from 'typescript';
import { CLOSURE_RULES } from './live.js';

export type WatchSource = { name: string; text: string };

function stringLiteralsIn(node: ts.Node): string[] {
  const out: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) out.push(n.text);
    ts.forEachChild(n, visit);
  };
  visit(node);
  return out;
}

/** Collect all detectable WATCH incident line names from live.ts and axes.ts, including nonliteral axes.active pushes. */
export function collectDetectableWatchLines(sources: readonly WatchSource[]): string[] {
  const lines = new Set<string>();
  for (const { name, text } of sources) {
    const sf = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
    const decls = new Map<string, ts.Expression>();
    const indexDecls = (n: ts.Node) => {
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) {
        decls.set(n.name.text, n.initializer);
      }
      ts.forEachChild(n, indexDecls);
    };
    indexDecls(sf);

    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n)) {
        if (ts.isIdentifier(n.expression) && n.expression.text === 'hit' && n.arguments.length >= 1) {
          const arg0 = n.arguments[0]!;
          const argText = arg0.getText(sf);
          // `axes.active` items are dispatched in live.ts via `key.slice(0, split)` and collected from `active.push(...)` below.
          if (argText !== 'key.slice(0, split)') {
            const direct = stringLiteralsIn(arg0);
            const fromDecl = direct.length === 0 && ts.isIdentifier(arg0) && decls.has(arg0.text)
              ? stringLiteralsIn(decls.get(arg0.text)!)
              : [];
            const found = [...direct, ...fromDecl];
            if (found.length) for (const l of found) lines.add(l);
            else lines.add(`<dynamic:${argText}>`);
          }
        } else if (
          ts.isPropertyAccessExpression(n.expression) &&
          ts.isIdentifier(n.expression.expression) &&
          n.expression.expression.text === 'active' &&
          n.expression.name.text === 'push' &&
          n.arguments.length >= 1
        ) {
          const arg0 = n.arguments[0]!;
          const direct = stringLiteralsIn(arg0);
          const fromDecl = direct.length === 0 && ts.isIdentifier(arg0) && decls.has(arg0.text)
            ? stringLiteralsIn(decls.get(arg0.text)!)
            : [];
          const found = [...direct, ...fromDecl];
          if (found.length) {
            for (const entry of found) {
              const split = entry.lastIndexOf(':');
              lines.add(split === -1 ? entry : entry.slice(0, split));
            }
          } else {
            lines.add(`<dynamic-active:${arg0.getText(sf)}>`);
          }
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return [...lines];
}

/** Return detectable incident lines that have no registered closure rule in CLOSURE_RULES (or provided rules). */
export function findUncoveredWatchLines(
  sources: readonly WatchSource[],
  rules: ReadonlySet<string> = CLOSURE_RULES,
): string[] {
  return collectDetectableWatchLines(sources).filter(line => !rules.has(line));
}
