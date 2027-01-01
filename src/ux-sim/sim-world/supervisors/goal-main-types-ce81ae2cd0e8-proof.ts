// GOAL-MAIN-TYPES-CE81AE2CD0E8-PROOF — failure-close-waits-for-conductor passes tsgo without TS2322 or TS2352
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const TARGET_FILE = 'src/ux-sim/sim-world/supervisors/failure-close-waits-for-conductor.ts';
const TYPES_FILE = 'src/ux-sim/sim-world/types.ts';
const GIT_RUN_FILE = 'src/git-fs/smart-run.ts';
const TSCONFIG_FILE = 'tsconfig.json';

function checkProductContracts(): string | null {
  let typesText: string;
  let gitRunText: string;
  let tsconfigText: string;
  let targetText: string;
  try {
    typesText = readFileSync(join(REPO_ROOT, TYPES_FILE), 'utf8');
    gitRunText = readFileSync(join(REPO_ROOT, GIT_RUN_FILE), 'utf8');
    tsconfigText = readFileSync(join(REPO_ROOT, TSCONFIG_FILE), 'utf8');
    targetText = readFileSync(join(REPO_ROOT, TARGET_FILE), 'utf8');
  } catch (error) {
    return `could not read contract file: ${error instanceof Error ? error.message : String(error)}`;
  }

  if (!/export\s+type\s+SimWorldFailureUseSimWorldFailure\s*=\s*\{\s*readonly\s+ok:\s*false;\s*readonly\s+diff:\s*string;/u.test(typesText)) {
    return `${TYPES_FILE} weakened SimWorldFailureUseSimWorldFailure`;
  }
  if (!/export\s+interface\s+GitOut\s*\{\s*status:\s*number\s*\|\s*null;\s*stdout:\s*string;\s*stderr:\s*string;/u.test(gitRunText)) {
    return `${GIT_RUN_FILE} weakened GitOut`;
  }
  if (!/"strict"\s*:\s*true/u.test(tsconfigText)) {
    return `${TSCONFIG_FILE} weakened strict compiler setting`;
  }
  if (/@ts-ignore|@ts-expect-error|@ts-nocheck|\bas\s+any\b|:\s*any\b/u.test(targetText)) {
    return `${TARGET_FILE} contains forbidden type escape`;
  }
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-CE81AE2CD0E8-PROOF',
    title: 'failure-close-waits-for-conductor passes tsgo without TS2322 or TS2352',
    async run(ctx) {
      // 1 · Verify product types and compiler strictness were not weakened.
      const contractProblem = checkProductContracts();
      ctx.recorder.event('main-types.contract', { ok: contractProblem === null, problem: contractProblem });
      if (contractProblem !== null) {
        return simWorldFailure(contractProblem, 'weakened-product-type-or-escape');
      }

      // 2 · Run the repository compiler (tsgo) on failure-close-waits-for-conductor.ts.
      mkdirSync(ctx.universeRoot, { recursive: true });
      const project = join(ctx.universeRoot, 'tsconfig.goal-main-types-ce81ae2cd0e8.json');
      const config = {
        extends: join(REPO_ROOT, 'tsconfig.json'),
        compilerOptions: {
          noEmit: true,
          typeRoots: [join(REPO_ROOT, 'node_modules/@types'), join(REPO_ROOT, 'node_modules')],
        },
        include: [],
        files: [join(REPO_ROOT, TARGET_FILE)],
      };
      writeFileSync(project, JSON.stringify(config));
      const tsgo = join(REPO_ROOT, 'node_modules', '.bin', 'tsgo');
      if (!existsSync(tsgo)) {
        return simWorldFailure(`the repository compiler is missing: ${tsgo}`, 'compiler-missing');
      }
      const result = spawnSync(tsgo, ['--project', project, '--noEmit', '--pretty', 'false'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 120000,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (result.error || result.signal || result.status === null) {
        return simWorldFailure(
          `compiler did not complete: ${result.error?.message ?? result.signal ?? 'unknown'}`,
          'compiler-did-not-complete',
        );
      }

      const output = String(result.stdout ?? '') + String(result.stderr ?? '');
      const lines = output.split(/\r?\n/u).filter((line) => line.includes('error TS'));
      const ours = lines.filter((line) => line.startsWith(`${TARGET_FILE}(`));
      ctx.recorder.event('main-types.typecheck', {
        status: result.status,
        ours: ours.length,
        output: ours.slice(0, 5).join(' | ').slice(0, 2000),
      });
      if (ours.length !== 0) {
        return simWorldFailure(
          `repository compiler reported diagnostics for ${TARGET_FILE}: ${ours.slice(0, 3).join(' | ')}`,
          'compiler-reported-diagnostics',
        );
      }

      ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 1 });
      return { ok: true };
    },
  },
];
