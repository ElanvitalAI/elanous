// GOAL-LAND-REPAIR-57283-PROOF — Verify PR #57283 changed-tsc repair (rehearsalSteps PlanPaths + 0 diagnostics in rehearsal-prepare-rebuilds-pwa.ts and PR files)
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { rehearsalSteps } from '../../../release-loop/release-graph-exec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PWA_ENV_TARGETS = [
  'src/release-loop/release-graph-exec.ts',
  'src/ux-sim/sim-world/release/desktop-daily-win-sign-silent-fail.ts',
  'src/ux-sim/sim-world/supervisors/rehearsal-prepare-rebuilds-pwa.ts',
  'src/ux-sim/sim-world/supervisors/goal-main-types-04569cec2f2d-proof.ts',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-57283-PROOF',
    title: 'Verify PR #57283 rehearsalSteps PlanPaths repair and zero semantic diagnostics in target files',
    async run(ctx) {
      const repoRoot = resolve(import.meta.dir, '../../../..');
      const tsconfigPath = resolve(repoRoot, 'tsconfig.pwa-env.json');
      const cfg = ts.readConfigFile(tsconfigPath, (p) => readFileSync(p, 'utf8')).config;
      const parsed = ts.parseJsonConfigFileContent(cfg, ts.sys, repoRoot);
      const absFiles = PWA_ENV_TARGETS.map((rel) => resolve(repoRoot, rel));
      const program = ts.createProgram([resolve(repoRoot, 'types/next-process-env-mirror.d.ts'), ...absFiles], { ...parsed.options, noEmit: true });

      const failures: string[] = [];
      let completed = 0;

      for (let i = 0; i < PWA_ENV_TARGETS.length; i++) {
        const rel = PWA_ENV_TARGETS[i]!;
        const sf = program.getSourceFile(absFiles[i]!);
        if (!sf) {
          failures.push(`${rel}: source file missing`);
          continue;
        }
        const diags = program.getSemanticDiagnostics(sf).map((d) => {
          const pos = d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start) : null;
          return `L${pos ? pos.line + 1 : '?'}: TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`;
        });
        ctx.recorder.event('land-repair-tsc-check', { file: rel, errorCount: diags.length, errors: diags });
        if (diags.length > 0) {
          failures.push(...diags.map((m) => `${rel}: ${m}`));
        } else {
          completed += 1;
        }
      }

      const steps = rehearsalSteps(
        '0.4.27',
        { rehearsalAt: '2026-12-24T00:00:00Z', cutAt: '2026-12-24T01:00:00Z', publishAt: '2026-12-24T02:00:00Z' },
        { notesFile: '/tmp/notes.md', prepDir: '/tmp/prep' },
        { repo: '/tmp/repo', instanceRoot: '/tmp/inst', railHqHost: null, pregateHosts: [] },
      );
      const cutStep = steps.find((s) => s.id === 'cut');
      if (!cutStep?.cmd?.includes('/tmp/repo')) {
        failures.push(`U1: rehearsalSteps must propagate PlanPaths.repo into cut step cmd, got: ${cutStep?.cmd ?? 'missing'}`);
      } else {
        completed += 1;
      }

      ctx.recorder.event('simkit.metric', { tasks: PWA_ENV_TARGETS.length + 1, completed });
      if (failures.length > 0) {
        return simWorldFailure('PR #57283 repair verification failed', failures.join('\n'));
      }
      return { ok: true };
    },
  },
];
