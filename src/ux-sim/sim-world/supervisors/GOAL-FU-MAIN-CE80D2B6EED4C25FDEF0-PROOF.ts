import { execFileSync, spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Cell FU-MAIN-CE80D2B6EED4C25FDEF0 (failure E3CE5A2FE4FA7D42BD95-4278).
// Reproduced on clean origin/main (5781af553ac25fbcacf6f0c61fdef605ef02b6b2):
// src/judge-butler/judge-main-red.sim.test.ts passes 29/29 at seed 1.
const TEST_FILE = 'src/judge-butler/judge-main-red.sim.test.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-CE80D2B6EED4C25FDEF0-PROOF',
  title: 'judge-main-red.sim.test.ts passes on main at seed 1 (29 pass / 0 fail)',
  async run(ctx) {
    const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
    ctx.recorder.event('bun-test-scene', { file: TEST_FILE, repo, seed: 1 });
    const run = spawnSync('bun', ['test', '--seed', '1', TEST_FILE], {
      cwd: repo,
      encoding: 'utf8',
      timeout: 120_000,
    });
    const combined = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    if (run.status === 0 && /\b29 pass\b/.test(combined) && /\b0 fail\b/.test(combined)) {
      return { ok: true };
    }
    const diff = `bun test --seed 1 ${TEST_FILE} exit ${run.status}\n${combined.slice(-2000)}`;
    return simWorldFailure(diff, 'GOAL-FU-MAIN-CE80D2B6EED4C25FDEF0-PROOF bun test failed');
  },
}];
