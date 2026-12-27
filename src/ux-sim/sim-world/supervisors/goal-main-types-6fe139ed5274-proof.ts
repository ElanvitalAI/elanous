// Exercise the shipped restart supervisor and compile its reported failure branch against its actual outcome type.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as restart } from './WAKE-RESTART-FROM-THE-REAL-START.js';
import { wakeRestartTypeDiagnostics } from './wake-restart-typecheck.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-6FE139ED5274-PROOF',
  title: 'Wake restart failure detail remains typed and visible',
  async run(ctx) {
    try {
      const root = resolve(import.meta.dir, '../../../..');
      const diagnostics = wakeRestartTypeDiagnostics(path => readFileSync(resolve(root, path), 'utf8'));
      if (diagnostics.length !== 0) return simWorldFailure(`C1 expected no diagnostics; observed ${diagnostics.join('; ')}`);
      let readError = '';
      try {
        wakeRestartTypeDiagnostics(() => { throw new Error('synthetic source read failed'); });
      } catch (error) {
        readError = error instanceof Error ? error.message : String(error);
      }
      if (readError !== 'synthetic source read failed') return simWorldFailure(`W3 expected source read failure; observed ${readError}`);
      const result = await restart[0]!.run(ctx);
      if (!result.ok) return simWorldFailure(`U1 expected the real restart supervisor to pass; observed ${result.diff}`);
      ctx.recorder.event('wake-restart-type-proof', { diagnostics: 0, readError, realSupervisor: 'passed' });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`C1 expected a successful source read and type check; observed ${String(error)}`);
    }
  },
}];
