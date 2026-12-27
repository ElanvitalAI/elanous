import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { productReader } from '../product-files.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const fixtures = [
  'desktop-revoked-code-stale-green',
  'DESKTOP-SHARP-LAZY',
  'DESKTOP-SIX-LINES-REAL-APP',
  'desktop-win-codesign',
  'desktop-win-kit-signin-false-ok',
].map(name => join(root, 'src/ux-sim/sim-world/desktop', `${name}.sim.test.ts`));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-DA6A7EC37D97-PROOF',
  title: 'Five desktop scenario contexts satisfy the required product reader',
  async run(ctx) {
    const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
    if (config.error) return simWorldFailure('Could not read TypeScript configuration', 'config-read');
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    if (parsed.errors.length) return simWorldFailure('Could not parse TypeScript configuration', 'config-parse');
    const program = ts.createProgram(fixtures, { ...parsed.options, noEmit: true, incremental: false, composite: false });
    const problems: string[] = [];
    for (const file of fixtures) {
      const source = program.getSourceFile(file);
      if (!source) { problems.push(`${file}: could not read source`); continue; }
      for (const diagnostic of [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)]) {
        problems.push(`${file}: TS${diagnostic.code}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`);
      }
    }
    ctx.recorder.event('main-types.diagnostics', { fixtures: fixtures.length, errors: problems.length });
    if (problems.length !== 0) return simWorldFailure(problems.join('\n'), 'fixture-type-errors');

    mkdirSync(join(ctx.universeRoot, 'product'), { recursive: true });
    writeFileSync(join(ctx.universeRoot, 'product', 'example.txt'), 'real product bytes');
    const read = productReader(ctx.universeRoot, ctx.recorder, new Set());
    if (read('product/example.txt') !== 'real product bytes') return simWorldFailure('Product read returned incorrect bytes', 'product-read');
    let missingFailed = false;
    try { read('product/missing.txt'); } catch (error) { missingFailed = error instanceof Error && error.message.includes('expected an existing file'); }
    if (!missingFailed) return simWorldFailure('Missing product read did not report an error', 'missing-product');
    return { ok: true };
  },
}];
