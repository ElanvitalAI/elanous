// GOAL-MAIN-TYPES-8624420F1058-PROOF — the five supervisor proof fixtures satisfy SimWorldScenarioContext (readProduct
// provided) and the repository's own compiler, with the repository's own settings, reports no TS2741 for them. The
// recorded failure (TRAIN-MANAGER, main-types:8624420F1058, head 09de54f68129) was exactly five TS2741
// "Property 'readProduct' is missing" errors in these five files; commit 35eb7f88 (PR #56384) added the member to
// each fixture — this scene pins that repair with the compiler door the failure came through.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const fixtures = [
  'src/ux-sim/sim-world/supervisors/GOAL-SUBAGENT-BODY-TOOLS-PROOF.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-SUBAGENT-FANOUT-WITHIN-CELL-PROOF.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-SUBAGENT-TIMEOUT-POLICY-LONGRUN-PROOF.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-SUBAGENT-TOOLS-PARITY-PROOF.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-SUBAGENT-WATCHDOG-SUPERVISOR-PROOF.test.ts',
] as const;
const READER_LINE = "readProduct: () => { throw new Error('Unexpected product read'); },";
const FORBIDDEN = /\bas\s+unknown\s+as\b|@ts-ignore|\bany\b/u;

/** One row per fixture: a file that cannot be read, or is missing the reader, fails on its own line (never «passed»); the others still report. */
function fixtureRows(): { file: string; problem: string | null }[] {
  return fixtures.map((file) => {
    let text: string;
    try {
      text = readFileSync(join(REPO_ROOT, file), 'utf8');
    } catch {
      return { file, problem: 'could not read the fixture file' };
    }
    if (!text.includes(READER_LINE)) return { file, problem: 'expected the explicit readProduct member, observed none' };
    // Structural read: the member must sit inside the scene.run({...}) context object the kernel contract requires.
    const runAt = text.indexOf('scene.run({');
    const readerAt = text.indexOf(READER_LINE);
    if (runAt < 0 || readerAt < 0 || readerAt < runAt) return { file, problem: 'expected readProduct inside the scene.run context object' };
    const bodyAfter = text.slice(readerAt + READER_LINE.length);
    const close = bodyAfter.indexOf('})');
    if (close < 0) return { file, problem: 'expected the scene.run context object to close' };
    if (FORBIDDEN.test(text)) return { file, problem: 'forbidden type-escape token (any / as unknown as / @ts-ignore)' };
    return { file, problem: null };
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-8624420F1058-PROOF',
  title: 'The five supervisor proof fixtures provide readProduct and the real compiler reports no TS2741 for them',
  async run(ctx) {
    // 1 · Per-fixture structural rows: one failing file is one failing entry (never a silent zero), the rest still report.
    const rows = fixtureRows();
    const failed = rows.filter((row) => row.problem !== null);
    for (const row of failed) ctx.recorder.event('main-types.fixture', { file: row.file, problem: row.problem });
    if (failed.length > 0) return simWorldFailure(
      failed.map((row) => `${row.file}: ${row.problem}`).join(' · '),
      'missing readProduct in supervisor proof fixtures');

    // 2 · The real door the recorded failure came through: the repository's own compiler and settings over the five
    //     real files. A focused project (files: the five fixtures, extends the repo tsconfig.json) measures this
    //     cell in isolation; diagnostics in files outside the five are main's pre-existing debt and are recorded
    //     as events, not hidden — but they never fail this cell, whose claim is exactly these five files.
    mkdirSync(ctx.universeRoot, { recursive: true });
    const project = join(ctx.universeRoot, 'tsconfig.goals-main-types-8624420f1058.json');
    const config = {
      extends: join(REPO_ROOT, 'tsconfig.json'),
      compilerOptions: {
        // The project file lives in ctx.universeRoot (a temp dir); without these the repo's own types
        // (bun-types) cannot be found relative to it. Same two roots the repo itself resolves through.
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
    // 3 · The cell's verdict: the five fixtures carry no diagnostics of their own — TS2741 or otherwise.
    if (ours.length > 0) return simWorldFailure(
      `repository compiler reported diagnostics for the five fixtures: ${ours.slice(0, 3).join(' | ')}`,
      'compiler-reported-diagnostics-in-fixtures');
    return { ok: true };
  },
}];
