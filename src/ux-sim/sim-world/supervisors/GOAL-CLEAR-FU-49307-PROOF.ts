import { execFileSync, spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// CLEAR-FU-49307 — the four-hour clear sweep conductor harvest (U1/E1): a clear-with-edge review
// of an OPEN pending head dispatches cell CLEAR-FU-<pr> once, and re-running the same batch after
// a failed capsule adds no duplicate. The proof drives the REAL clearNode('review') over a real
// temp review ledger inside the bun test file, so the scene shells out to it instead of
// re-implementing the sweep in-process (#49408 scene architecture).
const TEST_FILE = 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49307-PROOF.test.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CLEAR-FU-49307-PROOF',
  title: 'CLEAR-FU-49307: conductor harvest with PR open re-dispatches the cell once; the board row carries the landed PR identity',
  async run(ctx) {
    const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
    ctx.recorder.event('bun-test-scene', { file: TEST_FILE, repo });
    const run = spawnSync('bun', ['test', TEST_FILE], { cwd: repo, encoding: 'utf8', timeout: 240_000 });
    if (run.status === 0) return { ok: true };
    const diff = `bun test exit ${run.status}\n${(run.stdout ?? '').slice(-2000)}\n${(run.stderr ?? '').slice(-2000)}`;
    return simWorldFailure(diff, 'GOAL-CLEAR-FU-49307-PROOF bun test failed');
  },
}];
