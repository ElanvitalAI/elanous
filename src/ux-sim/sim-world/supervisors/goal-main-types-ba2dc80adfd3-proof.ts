// Compile the six recorded files with their real imports and Next's ProcessEnv augmentation.
// Diagnostics in dependencies are recorded separately, never mistaken for a clean whole-project check.
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { readGraphContext } from '../../../../scripts/release-loop/node-verdict.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const targets = [
  'scripts/release-loop/desktop-feed-publish.sim.test.ts',
  'scripts/release-loop/gate-host-executor.test.ts',
  'scripts/release-loop/node-verdict.test.ts',
  'scripts/release-loop/release-branch.test.ts',
  'scripts/release-loop/release-loop-graph-structure.test.ts',
  'scripts/release-loop/release-loop-graph.test.ts',
].map(target => resolve(root, target));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-BA2DC80ADFD3-PROOF',
  title: 'Release test files compile with the required process environment',
  async run(ctx) {
    const file = join(ctx.universeRoot, 'context.json');
    writeFileSync(file, JSON.stringify({ input: { version: '0.2.4', previousVersion: '0.2.3' }, outputs: {} }));
    const context = readGraphContext({ NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: file });
    if (context.input.version !== '0.2.4' || context.input.previousVersion !== '0.2.3') {
      return simWorldFailure('context mismatch', 'context mismatch');
    }
    const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
    if (config.error) return simWorldFailure('cannot read typecheck config', ts.flattenDiagnosticMessageText(config.error.messageText, ' '));
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    const options: ts.CompilerOptions = { ...parsed.options, noEmit: true, types: ['bun-types'] };
    const files = [join(root, 'apps/pwa/node_modules/next/types/global.d.ts'), ...targets];
    const program = ts.createProgram(files, options);
    const diagnostics = files.flatMap(file => {
      const source = program.getSourceFile(file);
      return source ? [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)] : [];
    });
    const errors = diagnostics.filter(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error);
    const formatted = errors.map(diagnostic => `TS${diagnostic.code}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`);
    ctx.recorder.event('targeted-typecheck', { errors: formatted, targets: targets.length });
    if (errors.length !== 0) return simWorldFailure('recorded files have type errors', formatted.join('\n'));
    return { ok: true };
  },
}];
