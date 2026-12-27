import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const file = join(root, 'src/ux-sim/sim-world/desktop/win-reversible-sandbox-preflight.sim.test.ts');
const hasMissingReader = (diagnostic: ts.Diagnostic) =>
  ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ').includes("Property 'readProduct' is missing");

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-367466A8F1B9F457C75E-PROOF',
  title: 'Windows sandbox preflight fixture supplies the required product reader',
  async run(ctx) {
    try {
      const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
      if (config.error) throw new Error('Cannot read TypeScript configuration');
      const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
      if (parsed.errors.length) throw new Error('Cannot parse TypeScript configuration');
      const options: ts.CompilerOptions = { ...parsed.options, noEmit: true, incremental: false, composite: false };
      const host = ts.createCompilerHost(options);
      const program = ts.createProgram([file], options, host);
      const source = program.getSourceFile(file);
      if (!source) throw new Error('Cannot load the recorded test file');
      const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
      if (diagnostics.length) throw new Error(diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('; '));
      const original = source.text;
      const stripped = original.replace(/readProduct:\s*productReader\(.+?new Set\(\)\),\s*/u, '');
      if (stripped === original) throw new Error('Cannot remove the fixture reader for the regression probe');
      const mutantHost: ts.CompilerHost = {
        ...host,
        getSourceFile(name, languageVersion, onError, shouldCreateNewSourceFile) {
          if (resolve(name) === file) return ts.createSourceFile(name, stripped, languageVersion, true);
          return program.getSourceFile(name) ?? host.getSourceFile(name, languageVersion, onError, shouldCreateNewSourceFile);
        },
      };
      const mutant = ts.createProgram([file], options, mutantHost, program);
      const mutantSource = mutant.getSourceFile(file);
      if (!mutantSource) throw new Error('Cannot load regression probe');
      const errors = mutant.getSemanticDiagnostics(mutantSource);
      const missing = errors.find(hasMissingReader);
      if (!missing) throw new Error(`Removing readProduct did not reproduce the missing-property diagnostic: ${errors.map(d => d.code).join(', ')}`);
      ctx.recorder.event('preflight.reader.typecheck', { diagnostics: diagnostics.length, mutantCode: missing.code, mutantMessage: ts.flattenDiagnosticMessageText(missing.messageText, ' ') });
      return { ok: true };
    } catch (error) {
      return simWorldFailure('Windows preflight reader typecheck failed', error instanceof Error ? error.message : String(error));
    }
  },
}];
