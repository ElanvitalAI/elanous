// GOAL-MAIN-TYPES-73A76FB2B454-PROOF — verifies union-proves-three-real-jobs.sim.test.ts and WEAVE-FROM-OLD-FORM.ts
// typecheck with zero diagnostics under strict tsconfig, without forbidden type escapes or weakened product types.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');

const TARGET_FILES = [
  'src/ux-sim/sim-world/fleet/union-proves-three-real-jobs.sim.test.ts',
  'src/ux-sim/sim-world/graph/WEAVE-FROM-OLD-FORM.ts',
] as const;

const FORBIDDEN_ESCAPES = [
  /\bas\s+any\b/u,
  /:\s*any\b/u,
  /\bas\s+unknown\s+as\b/u,
  /@ts-ignore/u,
  /@ts-expect-error/u,
  /\bas\s+never\b/u,
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-73A76FB2B454-PROOF',
    title: 'Target files typecheck with zero diagnostics and no forbidden escapes',
    async run(ctx) {
      const startedAt = performance.now();

      // 1 · Verify repository tsconfig.json is valid and compiler strictness is preserved.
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

      // 2 · Verify product types (SimWorldScenarioContext, spawnElanousSync) were not weakened.
      const typesText = readFileSync(join(REPO_ROOT, 'src/ux-sim/sim-world/types.ts'), 'utf8');
      for (const requiredSig of [
        'readonly recorder: SimWorldRecorder;',
        'readProduct(path: string): string;',
        'device<T>(id: string): T;',
      ]) {
        if (!typesText.includes(requiredSig)) {
          return simWorldFailure(
            `expected SimWorldScenarioContext to keep ${requiredSig}, observed missing or weakened signature`,
            'product-type-weakened',
          );
        }
      }
      const spawnText = ctx.readProduct('src/instance/spawn-elanous.ts');
      if (!spawnText.includes('SpawnSyncReturns<string | Buffer>')) {
        return simWorldFailure(
          'expected spawnElanousSync to keep SpawnSyncReturns<string | Buffer>, observed weakened return type',
          'product-type-weakened',
        );
      }

      // 3 · Run real TypeScript syntactic + semantic diagnostics on both target files.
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

      // 4 · Verify neither target file uses forbidden type escapes.
      for (const rel of TARGET_FILES) {
        let text: string;
        try {
          text = readFileSync(join(REPO_ROOT, rel), 'utf8');
        } catch {
          return simWorldFailure(`${rel}: could not read target file`, 'target-unreadable');
        }
        for (const pattern of FORBIDDEN_ESCAPES) {
          if (pattern.test(text)) {
            return simWorldFailure(
              `${rel}: forbidden type escape ${pattern.source}`,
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
