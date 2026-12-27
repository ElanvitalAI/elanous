import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const fixtures = [
  'src/ux-sim/sim-world/desktop/COREFIX-49722.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/COREFIX-49749-1.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/COREFIX-49749-2.sim.test.ts',
  'src/ux-sim/sim-world/elan-organ/subagent-fleet-win-host.test.ts',
  'src/ux-sim/sim-world/supervisors/subagent-heavy-make.test.ts',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-C48239E0FC19-PROOF',
  title: 'Scenario test contexts provide required product reader',
  async run(ctx) {
    for (const file of fixtures) {
      // These are the test fixtures themselves, not product files exposed by readProduct.
      const source = ts.createSourceFile(file, readFileSync(resolve(import.meta.dir, '../../../../', file), 'utf8'), ts.ScriptTarget.Latest, true);
      const contexts: ts.ObjectLiteralExpression[] = [];
      const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
          && node.expression.name.text === 'run' && node.arguments[0] && ts.isObjectLiteralExpression(node.arguments[0])) contexts.push(node.arguments[0]);
        ts.forEachChild(node, visit);
      };
      visit(source);
      if (contexts.length !== 1) return simWorldFailure(`${file}: expected one scene context, observed ${contexts.length}`);
      const reader = contexts[0]!.properties.find(p => ts.isPropertyAssignment(p) && p.name.getText(source) === 'readProduct');
      if (!reader || !ts.isPropertyAssignment(reader) || !ts.isArrowFunction(reader.initializer)
        || !ts.isBlock(reader.initializer.body) || reader.initializer.body.statements.length !== 1
        || !ts.isThrowStatement(reader.initializer.body.statements[0]!)) {
        return simWorldFailure(`${file}: expected an explicit throwing readProduct in scene context`);
      }
    }
    ctx.recorder.event('context-readers-checked', { count: 5 });
    return { ok: true };
  },
}];
