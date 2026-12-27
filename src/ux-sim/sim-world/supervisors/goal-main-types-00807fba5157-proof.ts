// GOAL-MAIN-TYPES-00807FBA5157-PROOF — the five sim-world test fixtures provide readProduct and pass tsgo without TS2741.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const TYPES_FILE = 'src/ux-sim/sim-world/types.ts';
const FIXTURES = [
  'src/ux-sim/sim-world/desktop/design-theme-tokens.sim.test.ts',
  'src/ux-sim/sim-world/ops/browser-design-apply-to-site-draft.test.ts',
  'src/ux-sim/sim-world/supervisors/browser-design-apply-to-site-draft.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/COREFIX-48327.test.ts',
  'src/ux-sim/sim-world/supervisors/COREFIX-49880-1.sim.test.ts',
] as const;
const FORBIDDEN = /\bas\s+unknown\s+as\b|@ts-ignore|@ts-expect-error|@ts-nocheck|\bany\b/u;
const REQUIRED_CONTEXT_MEMBER = /export\s+interface\s+SimWorldScenarioContext\b[\s\S]*?\breadProduct\s*\(\s*path\s*:\s*string\s*\)\s*:\s*string\s*;/u;

function checkFixtures(): { file: string; problem: string | null }[] {
  return FIXTURES.map((file) => {
    let text: string;
    try {
      text = readFileSync(join(REPO_ROOT, file), 'utf8');
    } catch {
      return { file, problem: 'could not read the fixture file' };
    }
    if (FORBIDDEN.test(text)) return { file, problem: 'forbidden type-escape token (any / as unknown as / @ts-ignore / @ts-expect-error / @ts-nocheck)' };
    if (!/\breadProduct\s*:/.test(text)) return { file, problem: 'expected explicit readProduct member, observed none' };
    return { file, problem: null };
  });
}

function checkRequiredProductType(): string | null {
  let text: string;
  try {
    text = readFileSync(join(REPO_ROOT, TYPES_FILE), 'utf8');
  } catch {
    return `could not read ${TYPES_FILE}`;
  }
  if (!REQUIRED_CONTEXT_MEMBER.test(text)) {
    return `${TYPES_FILE} must keep required readProduct(path: string): string on SimWorldScenarioContext`;
  }
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-00807FBA5157-PROOF',
    title: 'The five sim-world test fixtures provide readProduct and pass tsgo without TS2741',
    async run(ctx) {
      // 1 · Verify the product contract was not weakened (readProduct remains required on SimWorldScenarioContext).
      const typeProblem = checkRequiredProductType();
      ctx.recorder.event('main-types.product-type', { file: TYPES_FILE, ok: typeProblem === null });
      if (typeProblem !== null) {
        return simWorldFailure(typeProblem, 'weakened-product-type');
      }

      // 2 · Run the repository compiler (tsgo) with the repository tsconfig over the five fixtures.
      mkdirSync(ctx.universeRoot, { recursive: true });
      const project = join(ctx.universeRoot, 'tsconfig.goal-main-types-00807fba5157.json');
      const config = {
        extends: join(REPO_ROOT, 'tsconfig.json'),
        compilerOptions: {
          typeRoots: [join(REPO_ROOT, 'node_modules/@types'), join(REPO_ROOT, 'node_modules')],
        },
        include: [],
        files: FIXTURES.map((file) => join(REPO_ROOT, file)),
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
      const ours = lines.filter((line) => FIXTURES.some((file) => line.startsWith(`${file}(`)));
      const theirs = lines.filter((line) => !FIXTURES.some((file) => line.startsWith(`${file}(`)));
      ctx.recorder.event('main-types.typecheck', {
        status: result.status,
        ours: ours.length,
        theirs: theirs.length,
        output: ours.slice(0, 5).join(' | ').slice(0, 2000),
      });
      if (ours.length !== 0) {
        return simWorldFailure(
          `repository compiler reported diagnostics for the five fixtures: ${ours.slice(0, 3).join(' | ')}`,
          'compiler-reported-diagnostics-in-fixtures',
        );
      }

      // 3 · Verify all five fixtures declare explicit readProduct without forbidden type escapes.
      const rows = checkFixtures();
      const failed = rows.filter((row) => row.problem !== null);
      for (const row of failed) {
        ctx.recorder.event('main-types.fixture', { file: row.file, problem: row.problem });
      }
      if (failed.length !== 0) {
        return simWorldFailure(
          failed.map((row) => `${row.file}: ${row.problem}`).join(' · '),
          'missing-read-product-in-fixtures',
        );
      }

      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 1 });
      return { ok: true };
    },
  },
];
