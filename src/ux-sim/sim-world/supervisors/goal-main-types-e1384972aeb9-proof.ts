// GOAL-MAIN-TYPES-E1384972AEB9-PROOF — Verify release-loop test files typecheck under Next ProcessEnv
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TARGET_FILES = [
  'scripts/release-loop/docs-node.test.ts',
  'scripts/release-loop/emergency-publish-end-to-end-sim.test.ts',
  'scripts/release-loop/emergency-publish-graph-sim.test.ts',
  'scripts/release-loop/traffic-node.test.ts',
] as const;

const FORBIDDEN_ESCAPES = [': any', 'as any', 'as unknown as', '@ts-ignore', '@ts-expect-error'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-E1384972AEB9-PROOF',
    title: 'Verify release-loop test files typecheck under Next ProcessEnv',
    async run(ctx) {
      const repo = resolve(import.meta.dir, '../../../..');
      const config = ts.readConfigFile(join(repo, 'tsconfig.json'), ts.sys.readFile);
      if (config.error) {
        return simWorldFailure('cannot read TypeScript configuration', ts.flattenDiagnosticMessageText(config.error.messageText, ' '));
      }
      const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, repo);
      if (parsed.errors.length > 0) {
        return simWorldFailure(
          'invalid TypeScript configuration',
          parsed.errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')).join('; '),
        );
      }

      const nextEnvMirror = join(repo, 'types/next-process-env-mirror.d.ts');
      const targetPaths = TARGET_FILES.map(rel => join(repo, rel));

      for (const file of targetPaths) {
        const text = readFileSync(file, 'utf8');
        for (const token of FORBIDDEN_ESCAPES) {
          if (text.includes(token)) {
            return simWorldFailure(`forbidden type escape ${token} in ${file}`, token);
          }
        }
      }

      const program = ts.createProgram([nextEnvMirror, ...targetPaths], {
        ...parsed.options,
        noEmit: true,
      });

      const errors: string[] = [];
      for (const rel of TARGET_FILES) {
        const file = join(repo, rel);
        const source = program.getSourceFile(file);
        if (!source) return simWorldFailure(`source file missing: ${rel}`, file);
        const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
        for (const d of diagnostics) {
          const line = d.file && d.start !== undefined
            ? d.file.getLineAndCharacterOfPosition(d.start).line + 1
            : 0;
          errors.push(`${rel}:${line}: TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
        }
      }

      ctx.recorder.event('main-types.release-loop', { files: TARGET_FILES, errorCount: errors.length, errors });
      if (errors.length > 0) {
        return simWorldFailure('release-loop test files must typecheck under Next ProcessEnv', errors.join('\n'));
      }
      return { ok: true };
    },
  },
];
