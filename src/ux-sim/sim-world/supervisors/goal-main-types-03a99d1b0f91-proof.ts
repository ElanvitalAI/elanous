// GOAL-MAIN-TYPES-03A99D1B0F91-PROOF — verifies all 5 desktop sim-world test fixtures provide readProduct
// without forbidden type escapes, without weakening SimWorldScenarioContext or tsconfig strictness,
// and pass TypeScript typechecking with zero diagnostics (no TS2741).
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');

const TARGET_FILES = [
  'src/ux-sim/sim-world/desktop/goal-rtcu-cross-os-one-mac-proof.sim.test.ts',
  'src/ux-sim/sim-world/desktop/GOAL-RTCU-OUTPUT-FIRST-CARD-PROOF.sim.test.ts',
  'src/ux-sim/sim-world/desktop/goal-rtcu-reversible-computer-proof.sim.test.ts',
  'src/ux-sim/sim-world/desktop/GOAL-RTCU-WIN-HUMAN-DEMO-TO-RECIPE-PROOF.sim.test.ts',
  'src/ux-sim/sim-world/desktop/GOAL-WIN-RESOURCES-MISSING-CAPS-LIMITS-YAML-PROOF.sim.test.ts',
] as const;

const FORBIDDEN_READ_PRODUCT_ESCAPES = [
  /\bas\s+any\b/u,
  /:\s*any\b/u,
  /\bas\s+unknown\s+as\b/u,
  /@ts-ignore/u,
  /@ts-expect-error/u,
  /\bas\s+never\b/u,
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-03A99D1B0F91-PROOF',
    title: 'All 5 desktop sim-world test fixtures provide readProduct and pass typecheck without TS2741',
    async run(ctx) {
      const startedAt = performance.now();

      // 1 · Verify repository tsconfig.json is valid and strictness is preserved.
      const tsconfigText = ctx.readProduct('tsconfig.json');
      const config = ts.parseConfigFileTextToJson(join(REPO_ROOT, 'tsconfig.json'), tsconfigText);
      if (config.error) {
        return simWorldFailure(
          `tsconfig unreadable: ${ts.flattenDiagnosticMessageText(config.error.messageText, ' ')}`,
          'tsconfig-unreadable',
        );
      }
      const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, REPO_ROOT);
      if (parsed.errors.length > 0) {
        return simWorldFailure(
          `tsconfig invalid: ${parsed.errors.map((e) => ts.flattenDiagnosticMessageText(e.messageText, ' ')).join('; ')}`,
          'tsconfig-invalid',
        );
      }
      if (parsed.options.strict !== true) {
        return simWorldFailure(
          `expected tsconfig strict=true, observed ${String(parsed.options.strict)}`,
          'compiler-settings-weakened',
        );
      }

      // 2 · Verify SimWorldScenarioContext still requires non-optional readProduct(path: string): string.
      const typesText = readFileSync(join(REPO_ROOT, 'src/ux-sim/sim-world/types.ts'), 'utf8');
      if (!typesText.includes('readProduct(path: string): string;')) {
        return simWorldFailure(
          'expected SimWorldScenarioContext to require readProduct(path: string): string;, observed missing or weakened signature',
          'product-type-weakened',
        );
      }

      // 3 · Run real TypeScript semantic + syntactic diagnostics over all 5 target fixtures.
      const absFiles = TARGET_FILES.map((rel) => resolve(REPO_ROOT, rel));
      const program = ts.createProgram(absFiles, { ...parsed.options, noEmit: true });
      const errors: string[] = [];
      for (let i = 0; i < absFiles.length; i++) {
        const file = absFiles[i]!;
        const rel = TARGET_FILES[i]!;
        const source = program.getSourceFile(file);
        if (!source) {
          errors.push(`${rel}: missing from TypeScript program`);
          continue;
        }
        const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
        for (const d of diagnostics) {
          errors.push(`${rel}: TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
        }
      }

      const elapsedMs = Math.round(performance.now() - startedAt);
      if (errors.length > 0) {
        ctx.recorder.event('main-types.typecheck-failed', { count: errors.length, first: errors[0] });
        ctx.recorder.event('simkit.metric', { tasks: TARGET_FILES.length, completed: 0, hints: 0, calls: 1, timeMs: elapsedMs });
        return simWorldFailure(errors.join('\n'), 'typecheck-diagnostics-present');
      }

      // 4 · Verify all 5 fixture files provide explicit readProduct without forbidden type escapes.
      for (const rel of TARGET_FILES) {
        let text: string;
        try {
          text = readFileSync(join(REPO_ROOT, rel), 'utf8');
        } catch {
          return simWorldFailure(`${rel}: could not read fixture file`, 'fixture-unreadable');
        }
        const readProductLines = text.split(/\r?\n/u).filter((line) => /\breadProduct\s*:/u.test(line));
        if (readProductLines.length === 0) {
          return simWorldFailure(
            `${rel}: expected explicit readProduct property on SimWorldScenarioContext fixture, observed none`,
            'missing-read-product',
          );
        }
        for (const pattern of FORBIDDEN_READ_PRODUCT_ESCAPES) {
          if (readProductLines.some((line) => pattern.test(line))) {
            return simWorldFailure(
              `${rel}: forbidden type escape ${pattern.source} on readProduct`,
              'forbidden-type-escape',
            );
          }
        }
      }

      ctx.recorder.event('main-types.typecheck-passed', { files: TARGET_FILES.length, strict: true });
      ctx.recorder.event('simkit.metric', {
        tasks: TARGET_FILES.length,
        completed: TARGET_FILES.length,
        hints: 0,
        calls: 1,
        timeMs: elapsedMs,
      });
      return { ok: true };
    },
  },
];
