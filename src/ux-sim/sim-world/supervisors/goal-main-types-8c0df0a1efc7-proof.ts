// GOAL-MAIN-TYPES-8C0DF0A1EFC7-PROOF — the five desktop .sim.test.ts fixtures provide readProduct
// on SimWorldScenarioContext without type escapes or weaker product types, and the repository's own
// compiler (tsgo) with the repository's own settings reports no diagnostics for any of them.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const FIXTURES = [
  'src/ux-sim/sim-world/desktop/rtcu-weave-play-node.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-automations-logon.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-bundled-cli.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-caps-unlock.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-desktop-settings-connections-first-click.sim.test.ts',
] as const;

const READER_MEMBER = "readProduct: () => { throw new Error('Unexpected product read'); },";
const FORBIDDEN_ESCAPE = /\bas\s+unknown\s+as\s+SimWorldScenarioContext(?![\[.])|\bas\s+(?:any|never)\b|:\s*any\b|@ts-ignore|@ts-expect-error/u;

function checkFixtures(): { file: string; problem: string | null }[] {
  return FIXTURES.map((file) => {
    let text: string;
    try {
      text = readFileSync(join(REPO_ROOT, file), 'utf8');
    } catch {
      return { file, problem: 'could not read the fixture file' };
    }
    if (FORBIDDEN_ESCAPE.test(text)) {
      return { file, problem: 'forbidden type-escape token (any / as unknown as / @ts-ignore)' };
    }
    if (!text.includes(READER_MEMBER)) {
      return { file, problem: 'expected explicit throwing readProduct member on SimWorldScenarioContext' };
    }
    return { file, problem: null };
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-8C0DF0A1EFC7-PROOF',
    title: 'Desktop sim-world fixtures provide readProduct without type escapes',
    async run(ctx) {
      // 1 · Product type contract remains strict: readProduct is required (non-optional) on SimWorldScenarioContext.
      const typesText = readFileSync(join(REPO_ROOT, 'src/ux-sim/sim-world/types.ts'), 'utf8');
      if (!typesText.includes('readProduct(path: string): string;')) {
        return simWorldFailure('SimWorldScenarioContext.readProduct was weakened or removed', 'product-type-weakened');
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
          'missing readProduct in desktop sim fixtures',
        );
      }

      // 3 · Real repository compiler (tsgo) with repo tsconfig.json over the 5 fixtures.
      mkdirSync(ctx.universeRoot, { recursive: true });
      const project = join(ctx.universeRoot, 'tsconfig.goal-main-types-8c0df0a1efc7.json');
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
        output: lines.slice(0, 8).join(' | ').slice(0, 2000),
      });
      if (ours.length > 0) {
        return simWorldFailure(
          `repository compiler reported diagnostics for the five fixtures: ${ours.slice(0, 3).join(' | ')}`,
          'compiler-reported-diagnostics-in-fixtures',
        );
      }
      return { ok: true };
    },
  },
];
