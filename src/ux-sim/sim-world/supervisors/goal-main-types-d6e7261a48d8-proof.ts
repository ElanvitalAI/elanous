// GOAL-MAIN-TYPES-D6E7261A48D8-PROOF — proves the five SimWorldScenarioContext test fixtures provide readProduct
// without TS2741, type escapes, weaker product types, or weakened compiler settings.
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

const REQUIRED_CONTEXT_MEMBER = /export\s+interface\s+SimWorldScenarioContext\b[\s\S]*?\breadProduct\s*\(\s*path\s*:\s*string\s*\)\s*:\s*string\s*;/u;

const FORBIDDEN_ESCAPES = [
  /\bas\s+any\b/,
  /:\s*any\b/,
  /\bas\s+unknown\s+as\b/,
  /@ts-ignore/,
  /@ts-expect-error/,
  /@ts-nocheck/,
  /\bas\s+never\b/,
] as const;

function countExplicitReadProductProps(source: ts.SourceFile): number {
  let count = 0;
  function visit(node: ts.Node): void {
    if (
      (ts.isPropertyAssignment(node) || ts.isMethodDeclaration(node))
      && ts.isIdentifier(node.name)
      && node.name.text === 'readProduct'
    ) {
      count++;
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return count;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-D6E7261A48D8-PROOF',
    title: 'All five SimWorldScenarioContext test fixtures provide readProduct without TS2741 or type escapes',
    async run(ctx) {
      const repo = resolve(import.meta.dir, '../../../..');

      // C1.1 — Compiler settings in tsconfig.json remain strict and unmodified.
      const tsconfigPath = join(repo, 'tsconfig.json');
      const config = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
      if (config.error) {
        return simWorldFailure(
          `tsconfig unreadable: ${ts.flattenDiagnosticMessageText(config.error.messageText, ' ')}`,
          'tsconfig unreadable',
        );
      }
      const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, repo);
      if (parsed.errors.length > 0) {
        return simWorldFailure(
          `tsconfig invalid: ${parsed.errors.map(e => ts.flattenDiagnosticMessageText(e.messageText, ' ')).join('; ')}`,
          'tsconfig invalid',
        );
      }
      if (parsed.options.strict !== true) {
        return simWorldFailure(`tsconfig strict=${String(parsed.options.strict)} !== true`, 'compiler settings weakened');
      }

      // C1.2 — Product interface SimWorldScenarioContext keeps required readProduct(path: string): string.
      const typesText = readFileSync(join(repo, 'src/ux-sim/sim-world/types.ts'), 'utf8');
      if (!REQUIRED_CONTEXT_MEMBER.test(typesText)) {
        return simWorldFailure(
          'SimWorldScenarioContext.readProduct(path: string): string signature missing or weakened',
          'product type weakened',
        );
      }

      // C1.3 — None of the five target test files use type escapes.
      const asts: { rel: string; ast: ts.SourceFile }[] = [];
      for (const rel of TARGET_FILES) {
        const text = readFileSync(join(repo, rel), 'utf8');
        for (const pattern of FORBIDDEN_ESCAPES) {
          if (pattern.test(text)) {
            return simWorldFailure(`${rel} matched forbidden escape ${pattern.source}`, 'type escape used');
          }
        }
        asts.push({ rel, ast: ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true) });
      }

      // C1.4 & U1 — Real TypeScript compiler reports 0 diagnostics across all five target files.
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
        const diagnostics = [
          ...program.getSyntacticDiagnostics(source),
          ...program.getSemanticDiagnostics(source),
        ];
        for (const d of diagnostics) {
          errors.push(`${rel}: TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
        }
      }
      if (errors.length > 0) {
        ctx.recorder.event('typecheck-failed', { count: errors.length, first: errors[0] });
        return simWorldFailure(errors.join('\n'), errors[0]);
      }

      // C1.5 — Every target test fixture explicitly supplies readProduct (no hidden absence).
      for (const { rel, ast } of asts) {
        const propCount = countExplicitReadProductProps(ast);
        if (propCount < 1) {
          return simWorldFailure(`${rel}: expected >= 1 explicit readProduct property, observed ${propCount}`, 'missing readProduct property');
        }
      }

      ctx.recorder.event('typecheck-passed', { files: TARGET_FILES.length, strict: true });
      ctx.recorder.event('simkit.metric', { tasks: TARGET_FILES.length, completed: TARGET_FILES.length, hints: 0, calls: 1 });
      return { ok: true };
    },
  },
];
