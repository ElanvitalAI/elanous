// GOAL-MAIN-TYPES-B001A0D93902-PROOF — Recorded supervisor assertion type-checks
import assert from 'node:assert/strict';
import ts from 'typescript';
import { simWorldScenarios as money } from './promise-kept-ops-values-money-keys-rest-remaining-rest-c1.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-B001A0D93902-PROOF',
    title: 'Recorded supervisor assertion type-checks',
    async run(ctx) {
      try {
        const outcome = await money[0]!.run(ctx);
        assert.equal(outcome.ok, false);
        if (outcome.ok) throw new Error('Expected the existing snapshot acceptance probe to fail');
        assert.equal(outcome.reason, 'invalid snapshot must fail closed');

        const source = 'src/ux-sim/sim-world/supervisors/promise-kept-ops-values-money-keys-rest-remaining-rest-c1.ts';
        const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
        if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
        const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, '.');
        if (parsed.errors.length) {
          throw new Error(ts.formatDiagnostics(parsed.errors, {
            getCurrentDirectory: ts.sys.getCurrentDirectory,
            getCanonicalFileName: f => f,
            getNewLine: () => '\n',
          }));
        }
        const program = ts.createProgram([source], { ...parsed.options, noEmit: true });
        const file = program.getSourceFile(source);
        if (!file) throw new Error(`Cannot read ${source}`);
        const diagnostics = program.getSemanticDiagnostics(file).map(
          d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`,
        );
        assert.deepEqual(diagnostics, [], `Supervisor type diagnostics: ${diagnostics.join('; ')}`);

        ctx.recorder.event('supervisor-types.checked', {
          diagnostics: diagnostics.length,
          snapshotProbe: outcome.reason,
        });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
      }
    },
  },
];
