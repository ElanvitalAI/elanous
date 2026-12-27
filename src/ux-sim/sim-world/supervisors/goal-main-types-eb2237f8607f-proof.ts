import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TARGET_FILES = [
  'src/ux-sim/sim-world/supervisors/COREFIX-51908-1.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-GUARDIAN-DR-REPAIR-DOORS-POSTS.test.ts',
  'src/ux-sim/sim-world/fleet/capsule-harvest-outcome.test.ts',
  'src/ux-sim/sim-world/fleet/fleet-batch-shared-repo-fetch-race.test.ts',
  'src/ux-sim/sim-world/fleet/capsule-base-pr-head.test.ts',
] as const;

const FORBIDDEN_ESCAPES = [
  /\bas\s+any\b/,
  /:\s*any\b/,
  /\bas\s+unknown\s+as\b/,
  /@ts-ignore/,
  /@ts-expect-error/,
  /\bas\s+never\b/,
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-EB2237F8607F-PROOF',
    title: 'All five SimWorldScenarioContext test contexts provide readProduct without TS2741 or type escapes',
    async run(ctx) {
      const repo = resolve(import.meta.dir, '../../../..');
      const tsconfigPath = join(repo, 'tsconfig.json');
      const config = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
      if (config.error) {
        return simWorldFailure(`tsconfig unreadable: ${ts.flattenDiagnosticMessageText(config.error.messageText, ' ')}`, 'tsconfig unreadable');
      }
      const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, repo);
      if (parsed.errors.length > 0) {
        return simWorldFailure(`tsconfig invalid: ${parsed.errors.map(e => ts.flattenDiagnosticMessageText(e.messageText, ' ')).join('; ')}`, 'tsconfig invalid');
      }
      if (parsed.options.strict !== true) {
        return simWorldFailure(`tsconfig strict=${String(parsed.options.strict)} !== true`, 'compiler settings weakened');
      }

      const typesText = readFileSync(join(repo, 'src/ux-sim/sim-world/types.ts'), 'utf8');
      if (!typesText.includes('readProduct(path: string): string;')) {
        return simWorldFailure('SimWorldScenarioContext.readProduct signature missing or weakened', 'product type weakened');
      }

      for (const rel of TARGET_FILES) {
        const text = readFileSync(join(repo, rel), 'utf8');
        for (const pattern of FORBIDDEN_ESCAPES) {
          if (pattern.test(text)) {
            return simWorldFailure(`${rel} matched forbidden escape ${pattern.source}`, 'type escape used');
          }
        }
      }

      const absFiles = TARGET_FILES.map(rel => resolve(repo, rel));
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
      if (errors.length > 0) {
        ctx.recorder.event('typecheck-failed', { count: errors.length, first: errors[0] });
        return simWorldFailure(errors.join('\n'), errors[0]);
      }

      ctx.recorder.event('typecheck-passed', { files: TARGET_FILES.length, strict: true });
      return { ok: true };
    },
  },
];
