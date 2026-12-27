// GOAL-MAIN-TYPES-80D419846B3F-PROOF — the five desktop SimWorldScenarioContext test fixtures provide readProduct
// on SimWorldScenarioContext without type escapes or weaker product types, and tsgo reports no TS2741 diagnostics.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const TYPES_FILE = 'src/ux-sim/sim-world/types.ts';
const FIXTURES = [
  'src/ux-sim/sim-world/desktop/clean-mac-release-gate.sim.test.ts',
  'src/ux-sim/sim-world/desktop/design-dogfood-desktop.test.ts',
  'src/ux-sim/sim-world/desktop/design-project-link-ui.sim.test.ts',
  'src/ux-sim/sim-world/desktop/design-project-link.sim.test.ts',
  'src/ux-sim/sim-world/desktop/desktop-ai-connect-hub.sim.test.ts',
] as const;

const REQUIRED_CONTEXT_MEMBER = /export\s+interface\s+SimWorldScenarioContext\b[\s\S]*?\breadProduct\s*\(\s*path\s*:\s*string\s*\)\s*:\s*string\s*;/u;
const FORBIDDEN_ESCAPE = /\bas\s+unknown\s+as\b|\bas\s+(?:any|never)\b|:\s*any\b|@ts-ignore|@ts-expect-error|@ts-nocheck/u;

function checkFixtures(): { file: string; problem: string | null }[] {
  return FIXTURES.map((file) => {
    let text: string;
    try {
      text = readFileSync(join(REPO_ROOT, file), 'utf8');
    } catch {
      return { file, problem: 'could not read the fixture file' };
    }
    if (FORBIDDEN_ESCAPE.test(text)) {
      return { file, problem: 'forbidden type-escape token (any / as unknown as SimWorldScenarioContext / @ts-ignore)' };
    }
    if (!/\breadProduct\s*:/.test(text)) {
      return { file, problem: 'expected explicit readProduct member on SimWorldScenarioContext' };
    }
    return { file, problem: null };
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-80D419846B3F-PROOF',
    title: 'Desktop SimWorldScenarioContext fixtures provide explicit readProduct without TS2741',
    async run(ctx) {
      // 1 · Product type contract remains strict: readProduct is required (non-optional) on SimWorldScenarioContext.
      let typesText: string;
      try {
        typesText = readFileSync(join(REPO_ROOT, TYPES_FILE), 'utf8');
      } catch {
        return simWorldFailure(`could not read ${TYPES_FILE}`, 'types-file-unreadable');
      }
      const hasRequiredMember = REQUIRED_CONTEXT_MEMBER.test(typesText);
      ctx.recorder.event('main-types.product-type', { file: TYPES_FILE, ok: hasRequiredMember });
      if (!hasRequiredMember) {
        return simWorldFailure(
          `${TYPES_FILE} must keep required readProduct(path: string): string on SimWorldScenarioContext`,
          'product-type-weakened',
        );
      }

      // 2 · Structural & escape-free check across all 5 fixtures.
      const rows = checkFixtures();
      const failed = rows.filter((row) => row.problem !== null);
      for (const row of failed) {
        ctx.recorder.event('main-types.fixture', { file: row.file, problem: row.problem });
      }
      if (failed.length > 0) {
        return simWorldFailure(
          failed.map((row) => `${row.file}: ${row.problem}`).join(' · '),
          'missing-read-product-in-fixtures',
        );
      }

      // 3 · Real repository compiler (tsgo) with repo tsconfig.json over the 5 fixtures.
      mkdirSync(ctx.universeRoot, { recursive: true });
      const project = join(ctx.universeRoot, 'tsconfig.goal-main-types-80d419846b3f.json');
      writeFileSync(project, JSON.stringify({
        extends: join(REPO_ROOT, 'tsconfig.json'),
        compilerOptions: {
          typeRoots: [join(REPO_ROOT, 'node_modules/@types'), join(REPO_ROOT, 'node_modules')],
        },
        include: [],
        files: FIXTURES.map((file) => join(REPO_ROOT, file)),
      }));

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
        output: ours.slice(0, 8).join(' | ').slice(0, 2000),
      });
      if (result.status !== 0 && lines.length === 0) {
        return simWorldFailure(
          `repository compiler exited with status ${result.status} without diagnostics: ${output.slice(0, 300)}`,
          'compiler-failed-without-diagnostics',
        );
      }
      if (ours.length > 0) {
        return simWorldFailure(
          `repository compiler reported diagnostics for the five fixtures: ${ours.slice(0, 3).join(' | ')}`,
          'compiler-reported-diagnostics-in-fixtures',
        );
      }

      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 1 });
      return { ok: true };
    },
  },
];
