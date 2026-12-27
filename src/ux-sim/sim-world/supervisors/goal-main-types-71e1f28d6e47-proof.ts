// GOAL-MAIN-TYPES-71E1F28D6E47-PROOF — the five desktop win sim test fixtures satisfy SimWorldScenarioContext
// (readProduct provided) and the repository's own compiler, with the repository's own settings, reports no TS2741
// (or other diagnostics) for them. Recorded failure: TRAIN-MANAGER, main-types:71E1F28D6E47, head f3b1e774dbe0.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const fixtures = [
  'src/ux-sim/sim-world/desktop/win-native-vault-export.sim.test.ts',
  'src/ux-sim/sim-world/desktop/WIN-NODE-PART-FROM-THE-MIRROR.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-node-verify-heal.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-onboard-claude-desktop.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-onboard-codex-both.sim.test.ts',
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
    const runAt = text.search(/(?:scenario|simWorldScenarios\[0\]!)\.run\(\{/u);
    const readerAt = text.indexOf(READER_LINE);
    if (runAt < 0 || readerAt < 0 || readerAt < runAt) return { file, problem: 'expected readProduct inside the scenario.run context object' };
    const bodyAfter = text.slice(readerAt + READER_LINE.length);
    const close = bodyAfter.indexOf('})');
    if (close < 0) return { file, problem: 'expected the scenario.run context object to close' };
    const runBlock = text.slice(runAt, readerAt + READER_LINE.length + close + 2);
    if (FORBIDDEN.test(runBlock)) return { file, problem: 'forbidden type-escape token in scenario.run context' };
    return { file, problem: null };
  });
}

const TYPES_FILE = 'src/ux-sim/sim-world/types.ts';
const REQUIRED_CONTEXT_MEMBER = /export\s+interface\s+SimWorldScenarioContext\b[\s\S]*?\breadProduct\s*\(\s*path\s*:\s*string\s*\)\s*:\s*string\s*;/u;

type TypecheckOutcome =
  | { ok: true; status: number; ours: number; theirs: number; output: string }
  | { ok: false; reason: string; diff: string; status?: number; ours?: number; theirs?: number; output?: string };

let cachedTypecheck: TypecheckOutcome | null = null;

function runFixtureTypecheck(universeRoot: string): TypecheckOutcome {
  if (cachedTypecheck !== null) return cachedTypecheck;
  mkdirSync(universeRoot, { recursive: true });
  const project = join(universeRoot, 'tsconfig.goals-main-types-71e1f28d6e47.json');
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
  if (!existsSync(tsgo)) {
    cachedTypecheck = { ok: false, reason: `the repository compiler is missing: ${tsgo}`, diff: 'compiler-missing' };
    return cachedTypecheck;
  }
  const result = spawnSync(tsgo, ['--project', project, '--noEmit', '--pretty', 'false'], {
    cwd: REPO_ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error || result.signal || result.status === null) {
    cachedTypecheck = {
      ok: false,
      reason: `compiler did not complete: ${result.error?.message ?? result.signal ?? 'unknown'}`,
      diff: 'compiler-did-not-complete',
    };
    return cachedTypecheck;
  }
  const output = String(result.stdout ?? '') + String(result.stderr ?? '');
  const lines = output.split(/\r?\n/u).filter((line) => line.includes('error TS'));
  const ours = lines.filter((line) => fixtures.some((file) => line.startsWith(`${file}(`)));
  const theirs = lines.filter((line) => !fixtures.some((file) => line.startsWith(`${file}(`)));
  const summary = lines.slice(0, 8).join(' | ').slice(0, 2000);
  if (ours.length > 0) {
    cachedTypecheck = {
      ok: false,
      reason: `repository compiler reported diagnostics for the five fixtures: ${ours.slice(0, 3).join(' | ')}`,
      diff: 'compiler-reported-diagnostics-in-fixtures',
      status: result.status,
      ours: ours.length,
      theirs: theirs.length,
      output: summary,
    };
    return cachedTypecheck;
  }
  cachedTypecheck = { ok: true, status: result.status, ours: ours.length, theirs: theirs.length, output: summary };
  return cachedTypecheck;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-71E1F28D6E47-PROOF',
  title: 'The five desktop win sim test fixtures provide readProduct and pass tsgo without TS2741',
  async run(ctx) {
    let typesText: string;
    try {
      typesText = readFileSync(join(REPO_ROOT, TYPES_FILE), 'utf8');
    } catch {
      return simWorldFailure(`could not read ${TYPES_FILE}`, 'weakened-product-type');
    }
    if (!REQUIRED_CONTEXT_MEMBER.test(typesText)) {
      return simWorldFailure(`${TYPES_FILE} must keep required readProduct(path: string): string on SimWorldScenarioContext`, 'weakened-product-type');
    }

    const rows = fixtureRows();
    const failed = rows.filter((row) => row.problem !== null);
    for (const row of failed) ctx.recorder.event('main-types.fixture', { file: row.file, problem: row.problem });
    if (failed.length > 0) return simWorldFailure(
      failed.map((row) => `${row.file}: ${row.problem}`).join(' · '),
      'missing readProduct in desktop win sim fixtures');

    const tc = runFixtureTypecheck(ctx.universeRoot);
    if (tc.status !== undefined) {
      ctx.recorder.event('main-types.typecheck', {
        status: tc.status, ours: tc.ours, theirs: tc.theirs, output: tc.output,
      });
    }
    if (!tc.ok) return simWorldFailure(tc.reason, tc.diff);
    return { ok: true };
  },
}];
