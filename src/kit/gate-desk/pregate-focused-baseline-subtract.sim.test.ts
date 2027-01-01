// PREGATE-FOCUSED-BASELINE-SUBTRACT scenes (P0 · 12-18 #47870 win-release · #47880/#47920 gh-governor · #47893 dsp-rename went RED
// on tests already red on origin/main). The REAL light pregate script (buildPregateLightScript) run by bun in a throwaway git
// checkout whose origin/main already carries one red test. No shadow mode.
//   ① the PR touches the covered source · its only focused failure is main's own → GREEN · focusedBaseline.newRed [] · preexisting [it]
//   ② the PR adds a new failing test next to main's red → RED focused · newRed names only the new one
//   ④ of two tests of the PR one fails, as on main → main runs that file only · none fails → main runs none
//   ③ the baseline cannot be measured (main worktree refused) → focusedBaseline.error for infra publication (fail closed)
import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPregateLightScript } from './live.js';

interface Payload {
  failure: string | null;
  steps: { name: string; exit: number; rawExit?: number; baseline?: string }[];
  focusedBaseline?: { newRed?: string[]; preexisting?: string[]; mainFiles?: string[]; error?: string };
}

const MAIN_TEST = [
  "import { expect, test } from 'bun:test';",
  "import { value } from './calc';",
  "test('calc value', () => { expect(value).toBeGreaterThan(0); });",
  "test('already red on main', () => { expect(1).toBe(2); });",
  ''].join('\n');

const PASSING = "import { expect, test } from 'bun:test';\ntest('passes', () => { expect(1).toBe(1); });\n";

function pregate(opts: { newRed?: boolean; breakWorktree?: boolean; /** a second test of the PR that passes */ passing?: boolean; /** main has no red */ calm?: boolean }): Payload {
  const repo = mkdtempSync(join(tmpdir(), 'pregate-baseline-'));
  try {
    const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const put = (rel: string, text: string) => { mkdirSync(join(repo, rel, '..'), { recursive: true }); writeFileSync(join(repo, rel), text); };
    git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'simkit@example.invalid');
    put('package.json', JSON.stringify({ name: 'sim', private: true }));
    put('scripts/ci-typecheck-changed.ts', 'process.exit(0);\n'); // changed-tsc stand-in: this scene measures the focused step only
    put('src/with space/calc.ts', 'export const value = 1;\n');
    put('src/with space/calc.test.ts', opts.calm ? MAIN_TEST.replace('toBe(2)', 'toBe(1)') : MAIN_TEST);
    if (opts.passing) put('src/other.test.ts', PASSING);
    git('add', '-A'); git('commit', '-qm', 'base');
    git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
    put('src/with space/calc.ts', 'export const value = 2;\n');
    if (opts.newRed) put('src/with space/calc.test.ts', `${MAIN_TEST}test('new red from the PR', () => { expect(3).toBe(4); });\n`);
    if (opts.passing) put('src/other.test.ts', `${PASSING}// changed by the PR\n`);
    git('add', '-A'); git('commit', '-qm', 'pr');
    if (opts.breakWorktree) writeFileSync(join(repo, '.git', 'worktrees'), 'not a directory\n');
    let out = '';
    try { out = execFileSync(process.execPath, ['-e', buildPregateLightScript(null)], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { out = String((e as { stdout?: string }).stdout ?? ''); }
    const m = /__GATE_DESK_PREGATE_BEGIN__\r?\n(.+)\r?\n__GATE_DESK_PREGATE_END__/u.exec(out);
    if (!m?.[1]) throw new Error(`no pregate receipt: ${out.slice(-400)}`);
    return JSON.parse(m[1]) as Payload;
  } finally { rmSync(repo, { recursive: true, force: true }); }
}

describe('PREGATE-FOCUSED-BASELINE-SUBTRACT (real light pregate script · main-red subtracted)', () => {
  test('① only failures main already has → GREEN · preexisting recorded', () => {
    const r = pregate({});
    const f = r.steps.find((s) => s.name === 'focused');
    expect([r.failure, f?.exit, f?.rawExit !== 0, f?.baseline]).toEqual([null, 0, true, 'preexisting-only']);
    expect(r.focusedBaseline).toMatchObject({ mine: 1, onMain: 1, newFailures: [] });
    expect(r.focusedBaseline?.newRed).toEqual([]);
    expect(r.focusedBaseline?.preexisting).toEqual(['src/with space/calc.test.ts > already red on main']);
    expect(r.focusedBaseline?.mainFiles).toEqual(['src/with space/calc.test.ts']);
  });

  test('② a new failure next to main red → RED · newRed names only the new one', () => {
    const r = pregate({ newRed: true });
    expect([r.failure, r.steps.find((s) => s.name === 'focused')?.exit !== 0]).toEqual(['focused', true]);
    expect(r.focusedBaseline?.newRed).toEqual(['src/with space/calc.test.ts > new red from the PR']);
    expect(r.focusedBaseline?.preexisting).toEqual(['src/with space/calc.test.ts > already red on main']);
  });

  test('④ main runs only the file that failed here, and nothing when all passed (MAIN-IS-ASKED-WHAT-FAILED)', () => {
    const red = pregate({ passing: true }), calm = pregate({ passing: true, calm: true });
    expect([red.failure, red.focusedBaseline?.mainFiles, red.focusedBaseline?.preexisting]).toEqual([null, ['src/with space/calc.test.ts'], ['src/with space/calc.test.ts > already red on main']]);
    expect([calm.failure, calm.focusedBaseline?.mainFiles, calm.focusedBaseline?.newRed]).toEqual([null, [], []]);
  });

  test('③ baseline unmeasurable (main worktree refused) → reason recorded (fail closed)', () => {
    const r = pregate({ breakWorktree: true });
    expect([r.failure, r.steps.find((s) => s.name === 'focused')?.exit !== 0]).toEqual(['focused', true]);
    expect(r.focusedBaseline?.error).toMatch(/main worktree add failed/u);
  });
});
