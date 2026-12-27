import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldScenarios as harness } from '../harness/RESUMED-WORK-COUNTS-FROM-MAIN.js';
import { checkFaults } from './COREFIX-49682.js';
import { simWorldScenarios as ledger } from './REPAIR-ASK-WAITS-FOR-THE-LEDGER.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-D89BCF7E0489-PROOF',
  title: 'The affected real scenes run and their changed sources typecheck',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const files = [
      'src/ux-sim/sim-world/harness/RESUMED-WORK-COUNTS-FROM-MAIN.ts',
      'src/ux-sim/sim-world/supervisors/COREFIX-49682.ts',
      'src/ux-sim/sim-world/supervisors/REPAIR-ASK-WAITS-FOR-THE-LEDGER.ts',
    ].map(file => resolve(repo, file));
    const config = ts.readConfigFile(join(repo, 'tsconfig.json'), ts.sys.readFile);
    assert.equal(config.error, undefined, 'TypeScript config must be readable');
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, repo);
    assert.deepEqual(parsed.errors, [], 'TypeScript config must be valid');
    const program = ts.createProgram(files, { ...parsed.options, noEmit: true });
    for (const file of files) {
      const source = program.getSourceFile(file);
      assert.ok(source, `TypeScript source missing: ${file}`);
      const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
      assert.deepEqual(diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`), [], `${file} must typecheck`);
    }
    const resumed = harness[0];
    const repair = ledger[0];
    assert.ok(resumed && repair, 'affected scenes must exist');
    const harnessRoot = join(ctx.universeRoot, 'harness');
    const corefixRoot = join(ctx.universeRoot, 'corefix');
    const ledgerRoot = join(ctx.universeRoot, 'ledger');
    for (const dir of [harnessRoot, corefixRoot, ledgerRoot]) mkdirSync(dir, { recursive: true });
    assert.deepEqual(await resumed.run({ ...ctx, universeRoot: harnessRoot }), { ok: true });
    assert.deepEqual(checkFaults(corefixRoot), []);
    assert.deepEqual(await repair.run({ ...ctx, universeRoot: ledgerRoot }), { ok: true });
    return { ok: true };
  },
}];
