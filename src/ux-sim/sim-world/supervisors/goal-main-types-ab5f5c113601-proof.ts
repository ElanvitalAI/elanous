import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const fixtures = [
  'src/ux-sim/sim-world/supervisors/GOAL-SUBAGENT-BODY-TOOLS-PROOF.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-SUBAGENT-FANOUT-WITHIN-CELL-PROOF.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-SUBAGENT-TIMEOUT-POLICY-LONGRUN-PROOF.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-SUBAGENT-TOOLS-PARITY-PROOF.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-SUBAGENT-WATCHDOG-SUPERVISOR-PROOF.test.ts',
] as const;

function collectScenarioContexts(source: ts.SourceFile): ts.ObjectLiteralExpression[] {
  const contexts: ts.ObjectLiteralExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node)
      && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'run'
      && node.arguments[0]
      && ts.isObjectLiteralExpression(node.arguments[0])
    ) {
      contexts.push(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return contexts;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-AB5F5C113601-PROOF',
  title: 'Subagent supervisor test contexts provide required readProduct',
  async run(ctx) {
    for (const file of fixtures) {
      const text = readFileSync(resolve(import.meta.dir, '../../../../', file), 'utf8');
      if (/\bas\s+unknown\s+as\b|\bany\b|@ts-ignore/.test(text)) {
        return simWorldFailure(`${file}: forbidden type-escape token found`);
      }
      const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
      const contexts = collectScenarioContexts(source);
      if (contexts.length !== 1) return simWorldFailure(`${file}: expected one scene context, observed ${contexts.length}`);
      const reader = contexts[0]!.properties.find(p => ts.isPropertyAssignment(p) && p.name.getText(source) === 'readProduct');
      if (
        !reader
        || !ts.isPropertyAssignment(reader)
        || !ts.isArrowFunction(reader.initializer)
        || !ts.isBlock(reader.initializer.body)
        || reader.initializer.body.statements.length !== 1
        || !ts.isThrowStatement(reader.initializer.body.statements[0]!)
      ) {
        return simWorldFailure(`${file}: expected an explicit throwing readProduct in scene context`);
      }
    }
    ctx.recorder.event('context-readers-checked', { count: 5 });
    return { ok: true };
  },
}];
