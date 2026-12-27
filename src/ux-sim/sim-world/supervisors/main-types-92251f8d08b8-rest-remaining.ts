import { resolve } from 'node:path';
import ts from 'typescript';
import { simWorldScenarios as previousScenes } from './goal-main-types-92251f8d08b8-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Partial evidence only: these are the actual files changed by the earlier repair,
// not a claim about the rest of the original, unavailable diagnostic list.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-TYPES-92251F8D08B8-REST-REMAINING',
  title: 'Previously repaired scene files have no TypeScript diagnostics',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const configPath = resolve(root, 'tsconfig.json');
    const config = ts.readConfigFile(configPath, ts.sys.readFile);
    if (config.error) return simWorldFailure('TypeScript config unreadable', ts.flattenDiagnosticMessageText(config.error.messageText, ' '));
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    if (parsed.errors.length !== 0) return simWorldFailure('TypeScript config invalid', ts.formatDiagnostics(parsed.errors, {
      getCanonicalFileName: name => name, getCurrentDirectory: () => root, getNewLine: () => '\n',
    }));
    const files = [
      resolve(root, 'src/ux-sim/sim-world/supervisors/DR-REPAIR-WAITS-BEFORE-VERIFIED.ts'),
      resolve(root, 'src/ux-sim/sim-world/supervisors/goal-fail-struct-b27946ac1f99ad8ab003-3213-proof.ts'),
      resolve(root, 'src/ux-sim/sim-world/supervisors/goal-main-types-92251f8d08b8-proof.ts'),
    ];
    const program = ts.createProgram(files, { ...parsed.options, noEmit: true, incremental: false });
    for (const file of files) {
      const source = program.getSourceFile(file);
      if (!source) return simWorldFailure('Target source unreadable', file);
      const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
      if (diagnostics.length !== 0) return simWorldFailure('Target source has TypeScript diagnostics', ts.formatDiagnostics(diagnostics, {
        getCanonicalFileName: name => name, getCurrentDirectory: () => root, getNewLine: () => '\n',
      }));
      ctx.recorder.event('target.types', { file: source.fileName.slice(root.length + 1), diagnostics: diagnostics.length });
    }
    const previous = previousScenes[0];
    if (!previous) return simWorldFailure('Prior proof scene missing', 'Prior proof scene missing');
    const result = await previous.run(ctx);
    if (!result.ok) return simWorldFailure('Prior proof scene failed', JSON.stringify(result));
    return { ok: true };
  },
}];