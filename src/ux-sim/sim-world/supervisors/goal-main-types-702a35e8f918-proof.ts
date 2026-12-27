// Regression guard for the five scenario test call sites reported by TRAIN-MANAGER.
// Type-check only the reported files; this is not a whole-repository typecheck.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { productReader } from '../product-files.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const files = [
  'src/ux-sim/sim-world/desktop/win-native-remote-federation.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-FAIL-STRUCT-7D43B2BBC5B81B8B8A60-1345-PROOF.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/HOT-FILE-SPLIT-CLIENT-3B5F76.sim.test.ts',
  'src/ux-sim/sim-world/desktop/GOAL-OFFICE-RELAY-CROSS-PC-HANDOFF-PROOF.sim.test.ts',
  'src/ux-sim/sim-world/desktop/goal-office-rollout-manual-proof.sim.test.ts',
] as const;
const checkout = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-702A35E8F918-PROOF',
  title: 'Required product readers in scenario test contexts',
  async run(ctx) {
    const config = ts.readConfigFile(join(checkout, 'tsconfig.json'), ts.sys.readFile);
    if (config.error) return simWorldFailure(`tsconfig read failed: ${ts.flattenDiagnosticMessageText(config.error.messageText, ' ')}`);
    const options = ts.convertCompilerOptionsFromJson(config.config.compilerOptions, checkout);
    if (options.errors.length) return simWorldFailure(`tsconfig options failed: ${ts.flattenDiagnosticMessageText(options.errors[0]!.messageText, ' ')}`);
    const program = ts.createProgram(files.map(file => join(checkout, file)), { ...options.options, noEmit: true });
    for (const file of files) {
      const source = program.getSourceFile(join(checkout, file));
      if (!source) return simWorldFailure(`TypeScript could not read ${file}`);
      const diagnostics = program.getSemanticDiagnostics(source);
      if (diagnostics.length) return simWorldFailure(`${file}: TS${diagnostics[0]!.code}: ${ts.flattenDiagnosticMessageText(diagnostics[0]!.messageText, ' ')}`);
    }
    for (const file of files) {
      const source = ts.createSourceFile(file, readFileSync(join(checkout, file), 'utf8'), ts.ScriptTarget.Latest, true);
      let calls = 0;
      let missing = 0;
      const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
          && node.expression.name.text === 'run' && node.arguments.length > 0
          && ts.isObjectLiteralExpression(node.arguments[0])) {
          calls++;
          if (!node.arguments[0].properties.some(p => (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p))
            && ts.isIdentifier(p.name) && p.name.text === 'readProduct')) missing++;
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      if (calls !== 1 || missing !== 0) return simWorldFailure(`${file}: expected one scenario context with readProduct; observed calls=${calls}, missing=${missing}`);
    }
    const root = join(ctx.universeRoot, 'checkout');
    mkdirSync(join(root, 'product'), { recursive: true });
    writeFileSync(join(root, 'product', 'example.txt'), 'real product read\n');
    const reader = productReader(root, ctx.recorder, new Set());
    if (reader('product/example.txt') !== 'real product read\n') return simWorldFailure('product read returned unexpected contents');
    let rejected = false;
    try { reader('product/missing.txt'); } catch (error) {
      rejected = error instanceof Error && error.message.includes('expected an existing file');
    }
    if (!rejected) return simWorldFailure('missing product file did not report the read failure');
    ctx.recorder.event('main-types-context-check', { files: 5, readFailure: 'reported' });
    return { ok: true };
  },
}];
