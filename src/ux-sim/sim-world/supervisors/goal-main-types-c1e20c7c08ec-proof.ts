import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldScenarios as land } from '../op/land-tick-budget.js';
import { simWorldScenarios as busy } from './BUSY-HEADQUARTERS-STILL-BUYS-MISSING-SPOTS.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-C1E20C7C08EC-PROOF',
  title: 'The affected scenes typecheck and exercise their real paths',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const files = [
      'src/ux-sim/sim-world/op/land-tick-budget.ts',
      'src/ux-sim/sim-world/supervisors/BUSY-HEADQUARTERS-STILL-BUYS-MISSING-SPOTS.ts',
    ].map(file => resolve(repo, file));
    const config = ts.readConfigFile(join(repo, 'tsconfig.json'), ts.sys.readFile);
    assert.equal(config.error, undefined, 'TypeScript config must be readable');
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, repo);
    assert.deepEqual(parsed.errors, [], 'TypeScript config must be valid');
    const program = ts.createProgram(files, { ...parsed.options, declaration: true, noEmit: true });
    const errors: string[] = [];
    for (const file of files) {
      const source = program.getSourceFile(file);
      assert.ok(source, `TypeScript source missing: ${file}`);
      for (const d of [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source), ...program.getDeclarationDiagnostics(source)]) {
        errors.push(`${file}: TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
      }
    }
    assert.deepEqual(errors, [], `affected files have no TypeScript errors: ${errors.join(' | ')}`);
    const first = land[0];
    const second = busy[0];
    assert.ok(first && second, 'affected scenes must exist');
    for (const [scene, dir] of [[first, 'land'], [second, 'busy']] as const) {
      const universeRoot = join(ctx.universeRoot, dir);
      mkdirSync(universeRoot, { recursive: true });
      assert.deepEqual(await scene.run({ ...ctx, universeRoot }), { ok: true }, `${dir} real scene`);
    }
    return { ok: true };
  },
}];
