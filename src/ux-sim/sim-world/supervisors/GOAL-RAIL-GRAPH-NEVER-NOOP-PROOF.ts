import { execFileSync, spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Registers the PR-48629 bun-test scene (rail.now installs approved main in one tick and
// retries refusals — never a silent no-op) as a supervisors sim-world scenario. The real
// tick detaches process groups, so the scenario shells out to the existing bun test file
// instead of re-implementing the fleet in-process.
const TEST_FILE = 'src/ux-sim/sim-world/supervisors/GOAL-RAIL-GRAPH-NEVER-NOOP-PROOF.test.ts';

function makeProofScenario(id: string, title: string): SimWorldScenario {
  return {
    id,
    title,
    async run(ctx) {
      const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
      ctx.recorder.event('bun-test-scene', { file: TEST_FILE, repo });
      const run = spawnSync('bun', ['test', TEST_FILE], { cwd: repo, encoding: 'utf8', timeout: 240_000 });
      if (run.status === 0) return { ok: true };
      const diff = `bun test exit ${run.status}\n${(run.stdout ?? '').slice(-2000)}\n${(run.stderr ?? '').slice(-2000)}`;
      return simWorldFailure(diff, `${id} bun test failed`);
    },
  };
}

const PROOF_TITLE = 'rail.now starts in one tick, pins newest decided first-parent, and retries refusals';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  makeProofScenario('GOAL-RAIL-GRAPH-NEVER-NOOP-PROOF', PROOF_TITLE),
  makeProofScenario('RAIL-GRAPH-TRIGGER-CONDITION-STALE', PROOF_TITLE),
];
