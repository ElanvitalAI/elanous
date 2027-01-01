import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import ts from 'typescript';
import { simWorldScenarios as eventScenarios } from '../nexus/EVENT-RULE-ONE-EVENT-ONE-ACTION.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-85D6D0C80BDF-PROOF',
  title: 'The event rule store has no duplicate implementation',
  async run(ctx) {
    try {
      const file = resolve(import.meta.dir, '../../../event-rules/store.ts');
      const program = ts.createProgram([file], { noEmit: true, noResolve: true, skipLibCheck: true });
      const source = program.getSourceFile(file);
      assert.ok(source, 'event rule store must be readable by TypeScript');
      const duplicates = program.getSemanticDiagnostics(source).filter((diagnostic) => diagnostic.code === 2393);
      assert.equal(duplicates.length, 0, 'event rule store must have no TS2393 duplicate implementations');

      // A compiler-only mutation restores the deleted declaration without changing the real store or its runtime behavior.
      const declaration = "  valued(event: RuleEvent): boolean { return !(event.state === 'off' && event.why === 'off'); }";
      assert.equal(source.text.split(declaration).length, 2, 'the retained declaration must occur once');
      const mutant = source.text.replace(declaration, `${declaration}\n${declaration}`);
      const options: ts.CompilerOptions = { noEmit: true, noResolve: true, skipLibCheck: true };
      const host = ts.createCompilerHost(options);
      const originalGetSourceFile = host.getSourceFile.bind(host);
      host.getSourceFile = (name, languageVersion, onError, shouldCreateNewSourceFile) => name === file
        ? ts.createSourceFile(name, mutant, languageVersion, true)
        : originalGetSourceFile(name, languageVersion, onError, shouldCreateNewSourceFile);
      const mutantProgram = ts.createProgram([file], options, host);
      const mutantSource = mutantProgram.getSourceFile(file);
      assert.ok(mutantSource, 'the mutated store must be readable by TypeScript');
      assert.equal(mutantProgram.getSemanticDiagnostics(mutantSource).some((diagnostic) => diagnostic.code === 2393), true, 'restoring the duplicate must produce TS2393');
      const scene = eventScenarios[0];
      assert.ok(scene, 'event rule production-path scene must exist');
      return await scene.run(ctx);
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    }
  },
}];
