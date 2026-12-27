// GOAL-MAIN-TYPES-7D8DB369063A-PROOF — Windows simulation fixtures satisfy the SimWorldScenarioContext readProduct contract
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as updateScenarios } from '../desktop/win-native-edges-1215-update.js';

const root = resolve(import.meta.dir, '../../../..');
const files = [
  'src/ux-sim/sim-world/desktop/win-native-edges-1215-update.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-native-edges-1215.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-native-install-pwsh7.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-native-path-bridge.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-native-vault-dpapi.sim.test.ts',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-7D8DB369063A-PROOF',
    title: 'Windows simulation fixtures satisfy the SimWorldScenarioContext readProduct contract',
    async run(ctx) {
      if (!ctx.readProduct('src/cli/self-update.ts').includes('runReleaseUpdate')) {
        return simWorldFailure('Expected update entry point in product source', 'product-source');
      }
      const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
      if (config.error) return simWorldFailure('Cannot read TypeScript configuration', 'config');
      const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
      if (parsed.errors.length) return simWorldFailure('Cannot parse TypeScript configuration', 'config');
      const program = ts.createProgram(files.map(file => join(root, file)), {
        ...parsed.options, noEmit: true, incremental: false, composite: false,
      });
      for (const file of files) {
        const source = program.getSourceFile(join(root, file));
        if (!source) return simWorldFailure(`Cannot read source: ${file}`, 'source');
        const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
        if (diagnostics.length !== 0) {
          return simWorldFailure(
            `${file}: ${diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('; ')}`,
            'type-error',
          );
        }
        ctx.recorder.event('fixture.typecheck', { file, diagnostics: diagnostics.length });
      }
      const update = updateScenarios.find(scenario => scenario.id === 'WIN-NATIVE-EDGES-1215-UPDATE');
      if (!update) return simWorldFailure('Cannot find Windows update scenario', 'scenario');
      const result = await update.run(ctx);
      if (!result.ok) return result;
      return { ok: true };
    },
  },
];
