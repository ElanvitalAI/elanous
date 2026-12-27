// GOAL-MAIN-TYPES-835E18EA62B9-PROOF — the five sim-world test fixtures provide readProduct and the repository's
// own compiler reports no TS2741 or other diagnostics for them.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const fixtures = [
  'src/ux-sim/sim-world/pwa/english-chat-menu.sim.test.ts',
  'src/ux-sim/sim-world/pwa/hot-file-split-chatconversationlist-a915fb.sim.test.ts',
  'src/ux-sim/sim-world/guardian/codex-mirror-tagged-targets.test.ts',
  'src/ux-sim/sim-world/guardian/res-patrol-register-goal.test.ts',
  'src/ux-sim/sim-world/desktop/ai-connect-list.sim.test.ts',
] as const;
const FORBIDDEN = /\bas\s+unknown\s+as\b|@ts-ignore|\bany\b/u;

/** One row per fixture: a file that cannot be read, lacks readProduct, or uses a forbidden escape on it fails. */
function fixtureRows(): { file: string; problem: string | null }[] {
  return fixtures.map((file) => {
    let text: string;
    try {
      text = readFileSync(join(REPO_ROOT, file), 'utf8');
    } catch {
      return { file, problem: 'could not read the fixture file' };
    }
    const readProductLines = text.split(/\r?\n/u).filter((line) => /\breadProduct\s*:/.test(line));
    if (readProductLines.length === 0) {
      return { file, problem: 'expected explicit readProduct member, observed none' };
    }
    if (readProductLines.some((line) => FORBIDDEN.test(line))) {
      return { file, problem: 'forbidden type-escape token on readProduct (any / as unknown as / @ts-ignore)' };
    }
    return { file, problem: null };
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-835E18EA62B9-PROOF',
    title: 'All 5 sim-world test fixtures provide readProduct and pass tsgo without TS2741',
    async run(ctx) {
      // 1 · Run the repository compiler (tsgo) with the repository tsconfig over the five fixtures.
      mkdirSync(ctx.universeRoot, { recursive: true });
      const project = join(ctx.universeRoot, 'tsconfig.goals-main-types-835e18ea62b9.json');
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
      if (result.status !== 0 && lines.length === 0) {
        return simWorldFailure(
          `compiler exited with status ${result.status} without TS diagnostics: ${output.trim().slice(0, 300) || 'no output'}`,
          'compiler-exited-nonzero-without-diagnostics',
        );
      }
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
