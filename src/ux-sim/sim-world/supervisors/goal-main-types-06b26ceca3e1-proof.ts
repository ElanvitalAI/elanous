// GOAL-MAIN-TYPES-06B26CECA3E1-PROOF — Main has none of the reported type errors in GOAL-LAND-REPAIR-59322-PROOF.ts and GOAL-FLEET-FINISHES-COMMIT-PROOF.ts
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TARGET_FILES = [
  'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-59322-PROOF.ts',
  'src/ux-sim/sim-world/fleet/GOAL-FLEET-FINISHES-COMMIT-PROOF.ts',
] as const;

const SUPPRESSION_PATTERNS: readonly { label: string; re: RegExp }[] = [
  { label: '@ts-ignore', re: /@ts-ignore/ },
  { label: '@ts-expect-error', re: /@ts-expect-error/ },
  { label: '@ts-nocheck', re: /@ts-nocheck/ },
  { label: 'explicit any', re: /:\s*any\b|\bas\s+any\b/ },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-06B26CECA3E1-PROOF',
    title: 'Main has none of the reported type errors in GOAL-LAND-REPAIR-59322-PROOF.ts and GOAL-FLEET-FINISHES-COMMIT-PROOF.ts',
    async run(ctx) {
      const repoRoot = resolve(import.meta.dir, '../../../..');
      const configPath = join(repoRoot, 'tsconfig.json');
      const cfg = ts.readConfigFile(configPath, ts.sys.readFile);
      if (cfg.error) {
        return simWorldFailure('tsconfig.json could not be read', ts.flattenDiagnosticMessageText(cfg.error.messageText, '\n'));
      }
      const parsed = ts.parseJsonConfigFileContent(cfg.config, ts.sys, repoRoot);
      if (parsed.errors.length > 0) {
        return simWorldFailure('tsconfig.json parse error', parsed.errors.map(e => ts.flattenDiagnosticMessageText(e.messageText, '\n')).join('; '));
      }

      // Compiler settings must not be weakened or bumped to hide ES2022/strict errors.
      if (parsed.options.target !== ts.ScriptTarget.ES2022 || parsed.options.strict !== true) {
        return simWorldFailure('tsconfig.json compiler settings changed', JSON.stringify({ target: parsed.options.target, strict: parsed.options.strict }));
      }

      const absTargets = TARGET_FILES.map(rel => join(repoRoot, rel));
      const program = ts.createProgram(absTargets, parsed.options);

      const diagnostics: { file: string; code: number; message: string }[] = [];
      for (const rel of TARGET_FILES) {
        const abs = join(repoRoot, rel);
        const sf = program.getSourceFile(abs);
        if (!sf) {
          return simWorldFailure('target source file missing from TypeScript program', rel);
        }
        for (const diag of ts.getPreEmitDiagnostics(program, sf)) {
          diagnostics.push({
            file: rel,
            code: diag.code,
            message: ts.flattenDiagnosticMessageText(diag.messageText, ' '),
          });
        }
      }

      if (diagnostics.length > 0) {
        const first = diagnostics[0]!;
        return simWorldFailure(
          `${first.file}: TS${first.code} ${first.message}`,
          JSON.stringify(diagnostics),
        );
      }

      // Verify the repair did not rely on type suppressions, `any`, or `as unknown as`.
      for (const rel of TARGET_FILES) {
        const source = readFileSync(join(repoRoot, rel), 'utf8');
        for (const pat of SUPPRESSION_PATTERNS) {
          if (pat.re.test(source)) {
            return simWorldFailure(`${rel} contains forbidden ${pat.label}`, rel);
          }
        }
        const unknownCasts = source.split('\n').filter(line => line.includes('as unknown as'));
        const allowedLegacyCasts = rel.endsWith('GOAL-FLEET-FINISHES-COMMIT-PROOF.ts')
          ? unknownCasts.filter(line => line.includes("import('node:child_process').ChildProcess"))
          : [];
        if (unknownCasts.length > allowedLegacyCasts.length) {
          return simWorldFailure(`${rel} contains forbidden 'as unknown as' cast`, JSON.stringify(unknownCasts));
        }
      }

      ctx.recorder.event('main.types.06b26ceca3e1.proof', {
        checkedFiles: TARGET_FILES,
        diagnosticCount: diagnostics.length,
        target: 'ES2022',
        strict: true,
      });
      return { ok: true };
    },
  },
];
