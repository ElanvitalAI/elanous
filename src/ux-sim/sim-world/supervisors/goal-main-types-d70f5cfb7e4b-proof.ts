// GOAL-MAIN-TYPES-D70F5CFB7E4B-PROOF — All repaired scenario contexts provide a product reader
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const fixtures = [
  'src/ux-sim/sim-world/supervisors/GOAL-WATCHDOG-PRESERVE-CHILD-OUTCOME-PROOF.test.ts',
  'src/ux-sim/sim-world/worker/GOAL-MISSION-SEVEN-VERBS-PROOF.test.ts',
  'src/ux-sim/sim-world/worker/GOAL-SUBAGENT-SEVEN-VERBS-LIVE-PROOF.test.ts',
  'src/ux-sim/sim-world/desktop/design-apply-to-code.sim.test.ts',
  'src/ux-sim/sim-world/desktop/design-pick-in-desktop.test.ts',
] as const;

function hasExplicitReader(source: ts.SourceFile): boolean {
  const readers: ts.PropertyAssignment[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && node.name.getText(source) === 'readProduct') readers.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (readers.length !== 1) return false;
  const reader = readers[0]!;
  return ts.isArrowFunction(reader.initializer) && ts.isBlock(reader.initializer.body)
    && reader.initializer.body.statements.length === 1 && ts.isThrowStatement(reader.initializer.body.statements[0]!);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-D70F5CFB7E4B-PROOF',
  title: 'All repaired scenario contexts provide a product reader',
  async run(ctx) {
    for (const file of fixtures) {
      let sourceText: string;
      try {
        sourceText = readFileSync(resolve(import.meta.dir, '../../../../', file), 'utf8');
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        return simWorldFailure(`could not read ${file}: ${reason}`, 'could not read product fixture');
      }
      const source = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true);
      if (!hasExplicitReader(source)) {
        return simWorldFailure(`${file}: error TS2741: Property 'readProduct' is missing in type 'SimWorldScenarioContext'.`);
      }
    }
    ctx.recorder.event('main-types-context-readers-checked', { fixtureCount: 5, reader: 'explicit-throwing-handler' });
    return { ok: true };
  },
}];
