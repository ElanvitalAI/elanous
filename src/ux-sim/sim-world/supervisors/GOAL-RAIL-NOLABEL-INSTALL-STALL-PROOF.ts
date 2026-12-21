import { execFileSync, spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Registers the PR-48364 bun-test scene (every rail run goes through the labeled rail graph
// event — rail-now.sh callers migrated, unlabeled emits refused by name) as a supervisors
// sim-world scenario. The scene opens real trigger registries, so the scenario shells out to
// the existing bun test file instead of re-implementing the fleet in-process.
const TEST_FILE = 'src/ux-sim/sim-world/supervisors/GOAL-RAIL-NOLABEL-INSTALL-STALL-PROOF.test.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RAIL-NOLABEL-INSTALL-STALL-PROOF',
  title: 'rail runs dispatch labeled graph events; empty labels leave named refusals only',
  async run(ctx) {
    const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
    ctx.recorder.event('bun-test-scene', { file: TEST_FILE, repo });
    const run = spawnSync('bun', ['test', TEST_FILE], { cwd: repo, encoding: 'utf8', timeout: 240_000 });
    if (run.status === 0) return { ok: true };
    const diff = `bun test exit ${run.status}\n${(run.stdout ?? '').slice(-2000)}\n${(run.stderr ?? '').slice(-2000)}`;
    return simWorldFailure(diff, 'GOAL-RAIL-NOLABEL-INSTALL-STALL-PROOF bun test failed');
  },
}];
