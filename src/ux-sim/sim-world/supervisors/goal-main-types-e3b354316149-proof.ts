// GOAL-MAIN-TYPES-E3B354316149-PROOF — Five desktop sim-world scenario contexts type-check with required readProduct
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { productReader } from '../product-files.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');
const FIXTURES = [
  'src/ux-sim/sim-world/desktop/desktop-revoked-code-stale-green.sim.test.ts',
  'src/ux-sim/sim-world/desktop/DESKTOP-SHARP-LAZY.sim.test.ts',
  'src/ux-sim/sim-world/desktop/DESKTOP-SIX-LINES-REAL-APP.sim.test.ts',
  'src/ux-sim/sim-world/desktop/desktop-win-codesign.sim.test.ts',
  'src/ux-sim/sim-world/desktop/desktop-win-kit-signin-false-ok.sim.test.ts',
] as const;

const FORBIDDEN_ESCAPES = [/\bany\b/, /\bas\s+unknown\s+as\b/, /@ts-ignore/, /@ts-expect-error/, /\bas\s+never\b/];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-E3B354316149-PROOF',
    title: 'Five desktop sim-world scenario contexts type-check with required readProduct',
    async run(ctx) {
      const config = ts.readConfigFile(join(ROOT, 'tsconfig.json'), ts.sys.readFile);
      if (config.error) return simWorldFailure('Could not read TypeScript configuration', 'config-read');
      const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, ROOT);
      if (parsed.errors.length) return simWorldFailure('Could not parse TypeScript configuration', 'config-parse');
      if (parsed.options.strict !== true) return simWorldFailure('tsconfig strict mode was weakened', 'compiler-settings');

      const typesSource = readFileSync(join(ROOT, 'src/ux-sim/sim-world/types.ts'), 'utf8');
      if (!/\breadProduct\s*\(\s*path\s*:\s*string\s*\)\s*:\s*string\s*;/.test(typesSource)) {
        return simWorldFailure('SimWorldScenarioContext.readProduct is missing or weakened', 'weaker-product-type');
      }

      const absFixtures = FIXTURES.map(rel => join(ROOT, rel));
      for (const file of absFixtures) {
        const lines = readFileSync(file, 'utf8').split('\n');
        const readProductLines = lines.filter(line => line.includes('readProduct'));
        if (readProductLines.length === 0) {
          return simWorldFailure(`${file}: missing readProduct property`, 'missing-read-product');
        }
        for (const line of readProductLines) {
          for (const pattern of FORBIDDEN_ESCAPES) {
            if (pattern.test(line)) {
              return simWorldFailure(`${file}: forbidden type escape ${pattern} on readProduct`, 'forbidden-type-escape');
            }
          }
        }
      }

      const program = ts.createProgram(absFixtures, { ...parsed.options, noEmit: true, incremental: false, composite: false });
      const diagnostics: string[] = [];
      for (const file of absFixtures) {
        const source = program.getSourceFile(file);
        if (!source) {
          diagnostics.push(`${file}: could not read source`);
          continue;
        }
        for (const d of [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)]) {
          diagnostics.push(`${file}: TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
        }
      }
      ctx.recorder.event('main-types.diagnostics', { fixtures: absFixtures.length, errors: diagnostics.length });
      if (diagnostics.length !== 0) {
        return simWorldFailure(diagnostics.join('\n'), 'fixture-type-errors');
      }

      mkdirSync(join(ctx.universeRoot, 'product'), { recursive: true });
      writeFileSync(join(ctx.universeRoot, 'product', 'sample.txt'), 'verified product content');
      const reader = productReader(ctx.universeRoot, ctx.recorder, new Set());
      if (reader('product/sample.txt') !== 'verified product content') {
        return simWorldFailure('productReader returned unexpected content', 'product-read');
      }
      let missingThrew = false;
      try {
        reader('product/does-not-exist.txt');
      } catch (err) {
        missingThrew = err instanceof Error && err.message.includes('expected an existing file');
      }
      if (!missingThrew) {
        return simWorldFailure('Missing product file did not throw', 'missing-product');
      }
      return { ok: true };
    },
  },
];
