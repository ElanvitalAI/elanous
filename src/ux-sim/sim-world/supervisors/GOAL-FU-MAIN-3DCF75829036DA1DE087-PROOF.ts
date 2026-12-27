// GOAL-FU-MAIN-3DCF75829036DA1DE087-PROOF — recovery 05DDE431C5BB1B3C7C2D-7427
// C1/U1: bun check (the changed-tsc checker) is clean on the shipped scene.
// E1: taking out the index type on `seen` brings back TS7053 at the observation read.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SCENE_ID = 'GOAL-FU-MAIN-3DCF75829036DA1DE087-PROOF';
const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const FILE = 'src/ux-sim/sim-world/supervisors/SESSION-LOCK-OWN-LEAK.ts';
const LIVE_LINE = '    let seen: Record<string, boolean | string> = {};';
const TAKEN_OUT = '    let seen = {};';
const RED_LINE = "error TS7053: Element implicitly has an 'any' type because expression of type 'string' can't be used to index type '{}'.";

function check(cwd: string): { status: number | null; output: string; error?: string } {
  const run = spawnSync(process.execPath, ['check', '--no-pretty', '--no-follow-imports', FILE], {
    cwd, encoding: 'utf8', timeout: 120_000,
  });
  return { status: run.status, output: `${run.stdout ?? ''}\n${run.stderr ?? ''}`, error: run.error?.message };
}

function place(root: string, rel: string, body?: string): void {
  const dest = join(root, rel);
  mkdirSync(dirname(dest), { recursive: true });
  if (body !== undefined) writeFileSync(dest, body);
  else symlinkSync(join(REPO_ROOT, rel), dest);
}

function linkUnder(root: string, dir: string): void {
  for (const name of readdirSync(join(REPO_ROOT, dir))) {
    const rel = `${dir}/${name}`;
    if (rel === FILE) place(root, rel, readFileSync(join(REPO_ROOT, rel), 'utf8').replace(LIVE_LINE, TAKEN_OUT));
    else if (FILE.startsWith(`${rel}/`)) linkUnder(root, rel);
    else place(root, rel);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: SCENE_ID,
  title: 'changed-tsc is clean on the session-lock scene and red when the index type is taken out',
  async run(ctx) {
    const shipped = readFileSync(join(REPO_ROOT, FILE), 'utf8');
    if (shipped.split(LIVE_LINE).length !== 2) {
      return simWorldFailure(`E1: expected the index type once in ${FILE}`, SCENE_ID);
    }
    const main = check(REPO_ROOT);
    if (main.error || main.status !== 0 || !main.output.includes('No type errors in 1 file') || main.output.includes('error TS')) {
      return simWorldFailure(`C1/U1: changed-tsc not green (status=${String(main.status)} error=${String(main.error)})\n${main.output.slice(-3000)}`, SCENE_ID);
    }
    const mutant = mkdtempSync(join(tmpdir(), 'fu-main-3dcf-'));
    try {
      for (const name of ['node_modules', 'package.json', 'tsconfig.json', 'bunfig.toml']) place(mutant, name);
      linkUnder(mutant, 'src');
      const taken = check(mutant);
      const red = taken.output.split('\n').filter(line => line.includes(FILE) && line.includes('error TS7053'));
      if (taken.error || taken.status !== 1 || red.length !== 2 || !taken.output.includes(RED_LINE)) {
        return simWorldFailure(`E1: taking the index type out did not restore changed-tsc (status=${String(taken.status)} error=${String(taken.error)} lines=${red.length})\n${taken.output.slice(-3000)}`, SCENE_ID);
      }
      ctx.recorder.event('fu-main-3dcf75829036da1de087.verified', {
        file: FILE, check: 'changed-tsc', mainStatus: main.status, takenOutStatus: taken.status, errors: red.length,
      });
      return { ok: true };
    } finally {
      rmSync(mutant, { recursive: true, force: true });
    }
  },
}];
