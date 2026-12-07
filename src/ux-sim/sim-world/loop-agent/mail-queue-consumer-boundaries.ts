// CHAIN-CUT-MAIL-QUEUE-KIND-R2-2 — inspect the two direct consumer boundaries.
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import type { SimWorldScenario } from '../types.js';

function isMailQueueKind(node: ts.Node | undefined): boolean {
  return node !== undefined && ts.isStringLiteralLike(node)
    && /(?:^|\/)mail-queue-kind(?:\.[cm]?[jt]s)?$/.test(node.text);
}

/** Return the source lines of eager direct edges. Function bodies load at call time. */
export function eagerMailQueueEdges(source: string): number[] {
  const file = ts.createSourceFile('consumer.ts', source, ts.ScriptTarget.Latest, true);
  const lines: number[] = [];
  function visit(node: ts.Node): void {
    if (ts.isFunctionLike(node)) return;
    let eager = false;
    if (ts.isImportDeclaration(node) && isMailQueueKind(node.moduleSpecifier)) {
      eager = !node.importClause?.isTypeOnly;
    } else if (ts.isExportDeclaration(node) && isMailQueueKind(node.moduleSpecifier)) {
      eager = !node.isTypeOnly;
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      eager = !node.isTypeOnly && isMailQueueKind(node.moduleReference.expression);
    } else if (ts.isCallExpression(node) && isMailQueueKind(node.arguments[0])) {
      eager = node.expression.kind === ts.SyntaxKind.ImportKeyword
        || (ts.isIdentifier(node.expression) && node.expression.text === 'require');
    }
    if (eager) lines.push(file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1);
    ts.forEachChild(node, visit);
  }
  visit(file);
  return lines;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAIN-CUT-MAIL-QUEUE-KIND-R2-2',
  title: 'Graph consumers have no eager mail-queue kind edge',
  async run(ctx) {
    const synthetic = [
      { source: "import './mail-queue-kind.js';", expected: [1] },
      { source: "export const load = () => import('./mail-queue-kind.js');", expected: [] },
    ];
    for (const { source, expected } of synthetic) {
      const eagerLines = eagerMailQueueEdges(source);
      ctx.recorder.event('mail-queue.synthetic-boundary-inspected', { source, expected, eagerLines });
      if (eagerLines.join(',') !== expected.join(',')) {
        return { ok: false, reason: 'Synthetic import edge misclassified', diff: source };
      }
    }

    const violations: string[] = [];
    for (const consumer of ['graph-body.ts', 'land-graph-kind.ts']) {
      const path = new URL(`../../../loop-agent/v3/${consumer}`, import.meta.url);
      const eagerLines = eagerMailQueueEdges(readFileSync(path, 'utf8'));
      ctx.recorder.event('mail-queue.boundary-inspected', { consumer, eagerLines });
      if (eagerLines.length) violations.push(`${consumer} lines ${eagerLines.join(', ')}`);
    }
    return violations.length
      ? { ok: false, reason: 'Eager mail-queue kind edge', diff: violations.join('\n') }
      : { ok: true };
  },
}];
