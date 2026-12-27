// GOAL-FU-MAIN-FF40DBC0B309B6840AA3-PROOF — recovery E03F53AD146BF07A11B6-5729
// C1/U1: the recorded test is already green on this checkout.
// E1: taking the seed-2 assertion out of a copy of that test makes the same name fail.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SCENE_ID = 'GOAL-FU-MAIN-FF40DBC0B309B6840AA3-PROOF';
const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const TEST_REL = 'src/ux-sim/sim-world/supervisors/GOAL-REVIEW-POLICY-PR-INTENDED-REVERT-LOOP-PROOF.test.ts';
const TEST_NAME = 'own revert goes to the writer without a refresh (seed 2)';
const LIVE_LINE = 'expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });';
const BROKEN_LINE = 'expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: false, diff: "repair taken out" });';
const NAME_FILTER = TEST_NAME.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function runFile(cwd: string, file: string): { status: number | null; output: string; error?: string } {
  const run = spawnSync(process.execPath, ['test', file, '-t', NAME_FILTER], {
    cwd,
    encoding: 'utf8',
    timeout: 120_000,
  });
  return { status: run.status, output: `${run.stdout ?? ''}\n${run.stderr ?? ''}`, error: run.error?.message };
}

function link(src: string, dst: string): void {
  mkdirSync(dirname(dst), { recursive: true });
  symlinkSync(src, dst);
}

function counts(output: string, status: number | null, pass: number, fail: number): boolean {
  return status === (fail === 0 ? 0 : 1)
    && new RegExp(`\\b${pass} pass\\b`).test(output)
    && new RegExp(`\\b${fail} fail\\b`).test(output)
    && /\b1 filtered out\b/.test(output);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: SCENE_ID,
  title: 'own revert seed 2 is green on main and red when the assertion is taken out',
  async run(ctx) {
    const main = runFile(REPO_ROOT, TEST_REL);
    if (main.error || !counts(main.output, main.status, 1, 0)) {
      return simWorldFailure(`C1/U1: named test not green (status=${String(main.status)} error=${String(main.error)})\n${main.output.slice(-3000)}`, SCENE_ID);
    }
    const source = readFileSync(join(REPO_ROOT, TEST_REL), 'utf8');
    if (source.split(LIVE_LINE).length !== 2) {
      return simWorldFailure(`E1: expected the live assertion once in ${TEST_REL}`, SCENE_ID);
    }
    const mutant = mkdtempSync(join(tmpdir(), 'fu-main-ff40-'));
    try {
      for (const name of ['node_modules', 'package.json', 'bunfig.toml', 'tsconfig.json', 'test/preload-isolation.ts', 'test/preload-child-env.ts']) {
        link(join(REPO_ROOT, name), join(mutant, name));
      }
      const realDir = join(REPO_ROOT, 'src/ux-sim/sim-world/supervisors');
      const fakeDir = join(mutant, 'src/ux-sim/sim-world/supervisors');
      mkdirSync(fakeDir, { recursive: true });
      for (const name of readdirSync(realDir)) {
        if (name === 'GOAL-REVIEW-POLICY-PR-INTENDED-REVERT-LOOP-PROOF.test.ts') continue;
        link(join(realDir, name), join(fakeDir, name));
      }
      for (const rel of ['src/land-guard', 'src/land-graph', 'src/release-loop', 'src/kit']) {
        link(join(REPO_ROOT, rel), join(mutant, rel));
      }
      const copy = join(fakeDir, 'GOAL-REVIEW-POLICY-PR-INTENDED-REVERT-LOOP-PROOF.test.ts');
      writeFileSync(copy, source.replace(LIVE_LINE, BROKEN_LINE));
      const taken = runFile(mutant, copy);
      if (taken.error || !counts(taken.output, taken.status, 0, 1)) {
        return simWorldFailure(`E1: taking the assertion out did not restore the failure (status=${String(taken.status)} error=${String(taken.error)})\n${taken.output.slice(-3000)}`, SCENE_ID);
      }
      ctx.recorder.event('fu-main-ff40dbc0b309b6840aa3.verified', {
        file: TEST_REL,
        test: TEST_NAME,
        main: { status: main.status, pass: 1, fail: 0 },
        takenOut: { status: taken.status, pass: 0, fail: 1 },
      });
      return { ok: true };
    } finally {
      rmSync(mutant, { recursive: true, force: true });
    }
  },
}];
