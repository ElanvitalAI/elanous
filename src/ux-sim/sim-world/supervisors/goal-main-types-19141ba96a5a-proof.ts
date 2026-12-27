// GOAL-MAIN-TYPES-19141BA96A5A-PROOF — the five sim-world test fixtures provide readProduct and the repository's
// own compiler reports no TS2741 or other diagnostics for them.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const fixtures = [
  'src/ux-sim/sim-world/desktop/design-theme-tokens.sim.test.ts',
  'src/ux-sim/sim-world/ops/browser-design-apply-to-site-draft.test.ts',
  'src/ux-sim/sim-world/supervisors/browser-design-apply-to-site-draft.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/COREFIX-48327.test.ts',
  'src/ux-sim/sim-world/supervisors/COREFIX-49880-1.sim.test.ts',
] as const;
const FORBIDDEN = /\bas\s+unknown\s+as\b|@ts-ignore|\bany\b/u;

/** One row per fixture: a file that cannot be read or contains a forbidden type escape fails on its own line. */
function fixtureRows(): { file: string; problem: string | null }[] {
  return fixtures.map((file) => {
    let text: string;
    try {
      text = readFileSync(join(REPO_ROOT, file), 'utf8');
    } catch {
      return { file, problem: 'could not read the fixture file' };
    }
    if (FORBIDDEN.test(text)) return { file, problem: 'forbidden type-escape token (any / as unknown as / @ts-ignore)' };
    if (!/\breadProduct\s*:/.test(text)) return { file, problem: 'expected explicit readProduct member, observed none' };
    return { file, problem: null };
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-19141BA96A5A-PROOF',
    title: 'The five sim-world test fixtures provide readProduct and pass tsgo without TS2741',
    async run(ctx) {
      // 1 · Run the repository compiler (tsgo) with the repository tsconfig over the five fixtures.
      mkdirSync(ctx.universeRoot, { recursive: true });
      const project = join(ctx.universeRoot, 'tsconfig.goals-main-types-19141ba96a5a.json');
      const config = {
        extends: join(REPO_ROOT, 'tsconfig.json'),
        compilerOptions: {
          typeRoots: [join(REPO_ROOT, 'node_modules/@types'), join(REPO_ROOT, 'node_modules')],
        },
        include: [],
        files: fixtures.map((file) => join(REPO_ROOT, file)),
      };
      writeFileSync(project, JSON.stringify(config));
      const tsgo = join(REPO_ROOT, 'node_modules', '.bin', 'tsgo');
      if (!existsSync(tsgo)) return simWorldFailure(`the repository compiler is missing: ${tsgo}`, 'compiler-missing');
      const result = spawnSync(tsgo, ['--project', project, '--noEmit', '--pretty', 'false'], {
        cwd: REPO_ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024,
      });
      if (result.error || result.signal || result.status === null) {
        return simWorldFailure(`compiler did not complete: ${result.error?.message ?? result.signal ?? 'unknown'}`, 'compiler-did-not-complete');
      }
      const output = String(result.stdout ?? '') + String(result.stderr ?? '');
      const lines = output.split(/\r?\n/u).filter((line) => line.includes('error TS'));
      const ours = lines.filter((line) => fixtures.some((file) => line.startsWith(`${file}(`)));
      const theirs = lines.filter((line) => !fixtures.some((file) => line.startsWith(`${file}(`)));
      ctx.recorder.event('main-types.typecheck', {
        status: result.status, ours: ours.length, theirs: theirs.length,
        output: ours.slice(0, 5).join(' | ').slice(0, 2000),
      });
      if (ours.length > 0) {
        return simWorldFailure(
          `repository compiler reported diagnostics for the five fixtures: ${ours.slice(0, 3).join(' | ')}`,
          'compiler-reported-diagnostics-in-fixtures',
        );
      }

      // 2 · Structural check: all five fixtures provide readProduct without forbidden type escapes.
      const rows = fixtureRows();
      const failed = rows.filter((row) => row.problem !== null);
      for (const row of failed) ctx.recorder.event('main-types.fixture', { file: row.file, problem: row.problem });
      if (failed.length > 0) {
        return simWorldFailure(
          failed.map((row) => `${row.file}: ${row.problem}`).join(' · '),
          'missing-read-product-in-fixtures',
        );
      }

      return { ok: true };
    },
  },
];
