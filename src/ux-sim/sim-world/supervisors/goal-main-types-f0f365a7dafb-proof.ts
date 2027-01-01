import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { simWorldScenarios as originalScenes } from './goal-immune-spot-oscillation-antigen-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Check the real factory against the real headVerdict declaration, without pulling the entire train dependency graph into memory.
function portDiagnostics(): string[] {
  const root = resolve(import.meta.dir, '../../../..');
  const scenario = ts.createSourceFile('scenario.ts', readFileSync(resolve(root, 'src/ux-sim/sim-world/supervisors/goal-immune-spot-oscillation-antigen-proof.ts'), 'utf8'), ts.ScriptTarget.Latest, true);
  const body = ts.createSourceFile('body.ts', readFileSync(resolve(root, 'src/land-graph/train/body.ts'), 'utf8'), ts.ScriptTarget.Latest, true);
  const factories: ts.VariableDeclaration[] = [];
  const verdicts: ts.MethodSignature[] = [];
  const visitScenario = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'ports') factories.push(node);
    ts.forEachChild(node, visitScenario);
  };
  visitScenario(scenario);
  const train = body.statements.filter(ts.isInterfaceDeclaration).filter(node => node.name.text === 'TrainPorts');
  for (const member of train[0]?.members ?? []) {
    if (ts.isMethodSignature(member) && member.name.getText(body) === 'headVerdict') verdicts.push(member);
  }
  if (factories.length !== 1 || train.length !== 1 || verdicts.length !== 1) throw new Error('Expected one ports factory and one TrainPorts.headVerdict declaration');
  const text = `type Car = {}; interface TrainPorts { ${verdicts[0]!.getText(body)} }
    declare const prFiles: never[]; declare const baseFacts: {}; declare function proofOnly(files: never[], facts: {}): null; let landCalls = 0;
    const ${factories[0]!.getText(scenario)};
    declare function landOwned(ports: Pick<TrainPorts, 'headVerdict'>): void;
    landOwned(ports('body'));`;
  const virtual = '/main-types-port-check.ts';
  const options: ts.CompilerOptions = { strict: true, noEmit: true, skipLibCheck: true, types: [], target: ts.ScriptTarget.ESNext };
  const host = ts.createCompilerHost(options);
  const original = host.getSourceFile.bind(host);
  host.getSourceFile = (name, version, onError, fresh) => name === virtual ? ts.createSourceFile(name, text, version, true) : original(name, version, onError, fresh);
  return ts.getPreEmitDiagnostics(ts.createProgram([virtual], options, host)).map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
}

const originalTypeScene: SimWorldScenario = {
  id: 'GOAL-MAIN-TYPES-F0F365A7DAFB-PROOF',
  title: 'Landing proof ports keep their verdict type',
  async run(ctx) {
    const diagnostics = portDiagnostics();
    if (diagnostics.length !== 0) return simWorldFailure(diagnostics.join('\n'), 'Landing proof port does not typecheck');
    const original = originalScenes.find(scene => scene.id === 'GOAL-IMMUNE-SPOT-OSCILLATION-ANTIGEN-PROOF');
    if (!original) return simWorldFailure('Original landing proof scene is missing');
    const outcome = await original.run(ctx);
    if (!outcome.ok) return outcome;
    ctx.recorder.event('main-types-port', { diagnostics: 0, originalScene: 'GOAL-IMMUNE-SPOT-OSCILLATION-ANTIGEN-PROOF' });
    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  originalTypeScene,
  { ...originalTypeScene, id: 'GOAL-MAIN-TYPES-2F88F764E63A-PROOF' },
];
