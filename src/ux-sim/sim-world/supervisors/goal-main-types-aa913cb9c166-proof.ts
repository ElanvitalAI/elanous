import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldScenarios as existing } from './goal-main-types-0c3407f24c5f-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const files = [
  'src/ux-sim/sim-world/desktop/win-shell-adapter.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-shell-migrate-cli.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-shell-migrate-runners.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-signin-wait-no-cancel.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-tgz-gnu-pax.sim.test.ts',
].map((file) => join(root, file));

function missingReader(diagnostic: ts.Diagnostic): boolean {
  return /Property 'readProduct' is missing/.test(ts.flattenDiagnosticMessageText(diagnostic.messageText, ' '));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-AA913CB9C166-PROOF',
  title: 'Desktop fixture contexts retain required product reader',
  async run(ctx) {
    try {
      const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
      assert.equal(config.error, undefined, 'TypeScript config must be readable');
      const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
      assert.equal(parsed.errors.length, 0, 'TypeScript config must parse');
      const options: ts.CompilerOptions = { ...parsed.options, noEmit: true, incremental: false, composite: false };
      const program = ts.createProgram(files, options);
      for (const file of files) {
        const source = program.getSourceFile(file);
        assert.ok(source, `fixture must load: ${file}`);
        const errors = program.getSemanticDiagnostics(source).filter(missingReader);
        assert.equal(errors.length, 0, `${file}: readProduct diagnostic`);
      }
      // Recompile each real fixture with only its context property removed; keep disk untouched.
      for (const file of files) {
        const source = program.getSourceFile(file)!;
        const original = source.text;
        const stripped = original.replace(/readProduct: productReader\(resolve\(import\.meta\.dir, '\.\.\/\.\.\/\.\.\/\.\.'\), recorder, new Set\(\)\),\s*/, '');
        assert.notEqual(stripped, original, `${file}: repair must be removable`);
        const host = ts.createCompilerHost(options);
        const getSourceFile = host.getSourceFile.bind(host);
        host.getSourceFile = (name, languageVersion, onError, shouldCreateNewSourceFile) => resolve(name) === file
          ? ts.createSourceFile(name, stripped, languageVersion, true)
          : program.getSourceFile(name) ?? getSourceFile(name, languageVersion, onError, shouldCreateNewSourceFile);
        const mutated = ts.createProgram(files, options, host, program);
        const target = mutated.getSourceFile(file);
        assert.ok(target, `mutated fixture must load: ${file}`);
        assert.equal(mutated.getSemanticDiagnostics(target).some(missingReader), true, `${file}: removal must restore missing readProduct diagnostic`);
      }
      const result = await existing[0]!.run(ctx);
      assert.deepEqual(result, { ok: true });
      ctx.recorder.event('main-types.aa913cb9c166', { fixtures: 5, removed: 5 });
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return simWorldFailure(`AA913CB9C166 proof failed: ${message}`, message);
    }
  },
}];
