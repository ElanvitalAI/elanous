import ts from 'typescript';
import { resolve } from 'node:path';
import { dispatchWorkTogether } from '../../../skills/tools/work-together.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-8A0207114465-PROOF',
  title: 'Work-together results have a checked success flag',
  async run(ctx) {
    // Inspect the real exported declaration and its inferred return type without loading the whole repository.
    const file = resolve(import.meta.dir, '../../../skills/tools/work-together.ts');
    const program = ts.createProgram([file], { noResolve: true, skipLibCheck: true, strict: true, target: ts.ScriptTarget.ES2022, types: [] });
    const source = program.getSourceFile(file);
    if (!source) return simWorldFailure('C1: work-together source could not be read');
    const declaration = source.statements.find(ts.isFunctionDeclaration);
    const fn = source.statements.filter(ts.isFunctionDeclaration).find(node => node.name?.text === 'dispatchWorkTogether');
    if (!declaration || !fn) return simWorldFailure('C1: dispatchWorkTogether declaration missing');
    const checker = program.getTypeChecker();
    const signature = checker.getSignatureFromDeclaration(fn);
    const result = signature && checker.getAwaitedType(checker.getReturnTypeOfSignature(signature));
    const ok = result && checker.getPropertyOfType(result, 'ok');
    if (!ok || checker.typeToString(checker.getTypeOfSymbolAtLocation(ok, fn)) !== 'boolean')
      return simWorldFailure('C1: dispatchWorkTogether result lacks a boolean ok property');
    const refused = await dispatchWorkTogether({ document: 'not launched' }, { surface: 'chat', agentDepth: 1 });
    if (refused.ok !== false || refused.error !== 'work_together refused before launch: depth 1 reaches nesting.max_depth 1')
      return simWorldFailure('U1: nested dispatch was not refused');
    ctx.recorder.event('work-together-result', { ok: refused.ok });
    return { ok: true };
  },
}];
