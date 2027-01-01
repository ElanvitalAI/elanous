// The existing reach scene must both type-check and still drive the nightly desk.
import ts from 'typescript';
import { simWorldScenarios as reachScenes } from './WHO-CALLS-THIS-IN-THE-PRODUCT.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const target = 'src/ux-sim/sim-world/supervisors/WHO-CALLS-THIS-IN-THE-PRODUCT.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-61F32433F232-PROOF',
  title: 'The product reach scene supplies the complete main suite policy',
  async run(ctx) {
    const program = ts.createProgram([target], { noEmit: true, skipLibCheck: true, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, target: ts.ScriptTarget.ESNext });
    const source = program.getSourceFile(target);
    if (!source) return simWorldFailure('The reach scene source could not be read');
    const diagnostics = program.getSemanticDiagnostics(source);
    if (diagnostics.length !== 0) return simWorldFailure(`Expected 0 reach scene type errors; got ${diagnostics.length}: ${ts.flattenDiagnosticMessageText(diagnostics[0].messageText, ' ')}`);
    const scene = reachScenes.find(s => s.id === 'WHO-CALLS-THIS-IN-THE-PRODUCT');
    if (!scene) return simWorldFailure('The reach scene is missing');
    return await scene.run(ctx);
  },
}];
