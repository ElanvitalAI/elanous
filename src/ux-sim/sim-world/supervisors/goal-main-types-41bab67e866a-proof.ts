import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const fixtures = [
  'src/ux-sim/sim-world/ops/rtcu-scenario-reaction-bench-weekly.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/rtcu-reaction-weekly.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-RTCU-SUPERVISOR-METRICS-PROOF.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/rtcu-run-report-weekly.sim.test.ts',
  'src/ux-sim/sim-world/desktop/coevo-demo-azure-3x.sim.test.ts',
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
    if (
      ts.isVariableDeclaration(node)
      && node.type
      && ts.isTypeReferenceNode(node.type)
      && node.type.typeName.getText(source) === 'SimWorldScenarioContext'
      && node.initializer
      && ts.isObjectLiteralExpression(node.initializer)
    ) {
      contexts.push(node.initializer);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return contexts;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-41BAB67E866A-PROOF',
  title: 'Scenario test contexts provide required product reader',
  async run(ctx) {
    for (const file of fixtures) {
      // These are the test fixtures themselves, not product files exposed by readProduct.
      const source = ts.createSourceFile(file, readFileSync(resolve(import.meta.dir, '../../../../', file), 'utf8'), ts.ScriptTarget.Latest, true);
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
