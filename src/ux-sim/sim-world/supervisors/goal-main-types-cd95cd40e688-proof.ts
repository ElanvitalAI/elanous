// GOAL-MAIN-TYPES-CD95CD40E688-PROOF — Main has no type errors in work-part-chat, work-part-screen, COREFIX-47553, and GOAL-FU-MAIN-6C9BF1714BFD2BBA5AD9-PROOF
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TARGET_FILES = [
  'src/ux-sim/sim-world/desktop/work-part-chat.ts',
  'src/ux-sim/sim-world/desktop/work-part-screen.ts',
  'src/ux-sim/sim-world/ops/COREFIX-47553.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-6C9BF1714BFD2BBA5AD9-PROOF.ts',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-CD95CD40E688-PROOF',
    title: 'Main has no type errors in work-part-chat, work-part-screen, COREFIX-47553, and GOAL-FU-MAIN-6C9BF1714BFD2BBA5AD9-PROOF',
    async run(ctx) {
      const repoRoot = resolve(import.meta.dirname, '../../../..');
      const tsconfigRaw = readFileSync(join(repoRoot, 'tsconfig.json'), 'utf8');
      const tsconfig = JSON.parse(tsconfigRaw) as {
        compilerOptions?: { strict?: boolean; allowImportingTsExtensions?: boolean };
      };
      if (tsconfig.compilerOptions?.strict !== true || tsconfig.compilerOptions?.allowImportingTsExtensions) {
        return simWorldFailure(
          'compiler settings changed',
          `expected strict=true and allowImportingTsExtensions unset, observed ${JSON.stringify(tsconfig.compilerOptions)}`,
        );
      }

      for (const rel of TARGET_FILES) {
        const text = readFileSync(join(repoRoot, rel), 'utf8');
        if (text.includes('@ts-ignore') || text.includes('@ts-expect-error')) {
          return simWorldFailure('ts-ignore/ts-expect-error present', rel);
        }
      }

      const checkConfigPath = join(ctx.universeRoot, 'tsconfig.check4.json');
      writeFileSync(
        checkConfigPath,
        JSON.stringify({
          extends: join(repoRoot, 'tsconfig.json'),
          compilerOptions: {
            typeRoots: [join(repoRoot, 'node_modules'), join(repoRoot, 'node_modules/@types')],
            paths: {
              '@/*': [join(repoRoot, 'apps/pwa/src/*')],
              next: [join(repoRoot, 'types/next-in-root-program.d.ts')],
            },
          },
          include: TARGET_FILES.map((rel) => join(repoRoot, rel)),
        }),
      );

      const tsgoBin = join(repoRoot, 'node_modules/.bin/tsgo');
      const res = spawnSync(tsgoBin, ['--noEmit', '-p', checkConfigPath], {
        cwd: repoRoot,
        encoding: 'utf8',
      });
      const output = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim();
      const matchedErrors = output
        .split('\n')
        .filter((line) => TARGET_FILES.some((rel) => line.includes(rel)) && line.includes('error TS'));

      ctx.recorder.event('main-types.cd95cd40e688.check', {
        exitCode: res.status,
        errorCount: matchedErrors.length,
        targets: TARGET_FILES.length,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: TARGET_FILES.length,
        completed: res.status === 0 && matchedErrors.length === 0 ? TARGET_FILES.length : 0,
        hints: 0,
        calls: 1,
      });

      if (res.status !== 0 || matchedErrors.length > 0) {
        return simWorldFailure(
          `type errors in target files (${matchedErrors.length})`,
          matchedErrors.join('\n') || output.slice(0, 1000),
        );
      }

      return { ok: true };
    },
  },
];
