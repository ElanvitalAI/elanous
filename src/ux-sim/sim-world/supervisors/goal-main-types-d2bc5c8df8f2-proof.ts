// Verify the real fleet fixture with the repository compiler, and pin the lost contextual typing regression.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const file = join(root, 'src/ux-sim/sim-world/fleet/AGENT-PATTERNS-USED-EVERYWHERE.sim.test.ts');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-D2BC5C8DF8F2-PROOF',
  title: 'Fleet scenario recorder parameters retain contextual types',
  async run(ctx) {
    try {
      const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
      assert.equal(config.error, undefined, 'repository config must be readable');
      const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
      assert.equal(parsed.errors.length, 0, 'repository config must parse');
      assert.equal(parsed.options.strict, true);
      const options = { ...parsed.options, noEmit: true, incremental: false, composite: false };
      const program = ts.createProgram([file], options);
      const source = program.getSourceFile(file);
      assert.ok(source, 'fleet test must exist');
      const relevant = (p: ts.Program, s: ts.SourceFile) => p.getSemanticDiagnostics(s)
        .filter(d => d.code === 7006 && /Parameter '(?:name|data)'/.test(ts.flattenDiagnosticMessageText(d.messageText, ' ')))
        .map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')).sort();
      const observed = relevant(program, source);
      assert.deepEqual(observed, [], 'fleet callback must have no implicit-any parameter errors');

      // Recreate the old loss of contextual typing in a compiler-only overlay, without editing the checkout.
      const text = readFileSync(file, 'utf8');
      const marker = '      const result = await simWorldScenarios[0]!.run({';
      const broken = text.replace(marker, '      const capture = (name, data) => { events.push({ name, data }); };\n' + marker)
        .replace('event: (name, data) => { events.push({ name, data }); }', 'event: capture');
      assert.notEqual(broken, text, 'regression overlay must apply');
      const base = ts.createCompilerHost(options);
      const host: ts.CompilerHost = { ...base, getSourceFile(path, languageVersion, onError, fresh) {
        if (resolve(path) === file) return ts.createSourceFile(path, broken, languageVersion, true);
        return program.getSourceFile(path) ?? base.getSourceFile(path, languageVersion, onError, fresh);
      } };
      const edge = ts.createProgram([file], options, host, program);
      const edgeSource = edge.getSourceFile(file);
      assert.ok(edgeSource);
      assert.deepEqual(relevant(edge, edgeSource), [
        "Parameter 'data' implicitly has an 'any' type.",
        "Parameter 'name' implicitly has an 'any' type.",
      ], 'loss of contextual typing must reproduce both recorded diagnostics');
      ctx.recorder.event('typecheck', { file: 'fleet/AGENT-PATTERNS-USED-EVERYWHERE.sim.test.ts', diagnostics: observed, regression: relevant(edge, edgeSource) });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`Fleet contextual type proof failed: ${error instanceof Error ? error.message : String(error)}`, 'type-proof');
    }
  },
}];
