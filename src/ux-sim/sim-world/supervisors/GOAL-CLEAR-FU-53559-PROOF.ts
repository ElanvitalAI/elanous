import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// CLEAR-FU-53559 proof: PR #53559 (head 9286d329, merge fd65ef2f) isolated
// src/cli/pr-land-refusal-edge.test.ts from the track environment. The finding
// reproduced on pre-repair main only when ELANOUS_TRACK was set (8 pass / 3
// fail — refusal assertions missed); the repaired head keeps the existing
// refusal assertions passing in both environments. This scene keeps that
// invariant on the current checkout: run the real test file twice — with
// ELANOUS_TRACK removed and with ELANOUS_TRACK set — both must stay green.
const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const file = 'src/cli/pr-land-refusal-edge.test.ts';

function runOnce(env: NodeJS.ProcessEnv, label: 'unset' | 'set'): { status: number | null; output: string } {
  const run = spawnSync(process.execPath, ['test', file], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 120_000, env });
  const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
  if (run.error) return { status: null, output: `env=${label} error=${String(run.error)}\n${output.slice(-4000)}` };
  return { status: run.status, output: `env=${label}\n${output.slice(-4000)}` };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CLEAR-FU-53559-PROOF',
  title: 'Clear: pr land refusal edge tests stay green with ELANOUS_TRACK unset and set',
  async run(ctx) {
    const unsetEnv: NodeJS.ProcessEnv = { ...process.env };
    delete unsetEnv.ELANOUS_TRACK;
    const setEnv: NodeJS.ProcessEnv = { ...process.env, ELANOUS_TRACK: '1' };
    const unset = runOnce(unsetEnv, 'unset');
    const set = runOnce(setEnv, 'set');
    for (const result of [unset, set]) {
      const passes = /\b(\d+) pass\b/.exec(result.output);
      const passCount = passes ? Number(passes[1]) : 0;
      if (result.status !== 0 || !/\b0 fail\b/.test(result.output) || passCount < 1) {
        return simWorldFailure(result.output, 'track-env matrix not green: pr land refusal edge tests must pass with ELANOUS_TRACK unset and set');
      }
    }
    ctx.recorder.event('track-env-matrix-green', { file, env: ['unset', 'set'], fail: 0 });
    return { ok: true };
  },
}];
