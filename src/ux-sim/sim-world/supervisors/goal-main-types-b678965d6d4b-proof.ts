// GOAL-MAIN-TYPES-B678965D6D4B-PROOF — the five desktop rtcu sim test fixtures satisfy SimWorldScenarioContext
// (readProduct provided) and the repository's own compiler, with the repository's own settings, reports no TS2741
// (or other diagnostics) for them. Recorded failure: TRAIN-MANAGER, main-types:B678965D6D4B, head 43de1518dd50.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const fixtures = [
  'src/ux-sim/sim-world/desktop/rtcu-chat-voice-screen-repair.sim.test.ts',
  'src/ux-sim/sim-world/desktop/rtcu-chat-voice-screen.sim.test.ts',
  'src/ux-sim/sim-world/desktop/rtcu-cross-os-one-mac.sim.test.ts',
  'src/ux-sim/sim-world/desktop/rtcu-desktop-scenario-suite.sim.test.ts',
  'src/ux-sim/sim-world/desktop/rtcu-fanout-one-sentence-live.sim.test.ts',
] as const;
const READER_LINE = "readProduct: () => { throw new Error('Unexpected product read'); },";
const FORBIDDEN = /\bas\s+unknown\s+as\b|@ts-ignore|\bany\b/u;

/** One row per fixture: a file that cannot be read, or is missing the reader, fails on its own line (never «passed»). */
function fixtureRows(): { file: string; problem: string | null }[] {
  return fixtures.map((file) => {
    let text: string;
    try {
      text = readFileSync(join(REPO_ROOT, file), 'utf8');
    } catch {
      return { file, problem: 'could not read the fixture file' };
    }
    if (!text.includes(READER_LINE)) return { file, problem: 'expected the explicit readProduct member, observed none' };
    const runAt = text.indexOf('.run({');
    const readerAt = text.indexOf(READER_LINE);
    if (runAt < 0 || readerAt < 0 || readerAt < runAt) return { file, problem: 'expected readProduct inside the scenario run context object' };
    const bodyAfter = text.slice(readerAt + READER_LINE.length);
    const close = bodyAfter.indexOf('})');
    if (close < 0) return { file, problem: 'expected the scenario run context object to close' };
    const runBlock = text.slice(runAt, readerAt + READER_LINE.length + close + 2);
    if (FORBIDDEN.test(runBlock)) return { file, problem: 'forbidden type-escape token in scenario run context' };
    return { file, problem: null };
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-B678965D6D4B-PROOF',
  title: 'Five desktop rtcu sim test fixtures provide readProduct and pass tsgo without TS2741',
  async run(ctx) {
    // 1. Verify SimWorldScenarioContext still requires readProduct (no weakened product type).
    const typesText = readFileSync(join(REPO_ROOT, 'src/ux-sim/sim-world/types.ts'), 'utf8');
    if (!typesText.includes('readProduct(path: string): string;')) {
      return simWorldFailure('SimWorldScenarioContext no longer requires readProduct(path: string): string', 'weakened-product-type');
    }

    // 2. Run the repository's own compiler (tsgo) with the repository's own tsconfig.json against the five fixtures.
    mkdirSync(ctx.universeRoot, { recursive: true });
    const project = join(ctx.universeRoot, 'tsconfig.goals-main-types-b678965d6d4b.json');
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
      output: lines.slice(0, 8).join(' | ').slice(0, 2000),
    });
    if (ours.length > 0) return simWorldFailure(
      `repository compiler reported diagnostics for the five fixtures: ${ours.slice(0, 3).join(' | ')}`,
      'compiler-reported-diagnostics-in-fixtures');

    // 3. Verify each fixture explicitly provides readProduct without type-escape tokens.
    const rows = fixtureRows();
    const failed = rows.filter((row) => row.problem !== null);
    for (const row of failed) ctx.recorder.event('main-types.fixture', { file: row.file, problem: row.problem });
    if (failed.length > 0) return simWorldFailure(
      failed.map((row) => `${row.file}: ${row.problem}`).join(' · '),
      'missing readProduct in desktop sim fixtures');

    return { ok: true };
  },
}];
