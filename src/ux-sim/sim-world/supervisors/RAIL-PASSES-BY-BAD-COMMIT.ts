import { execFileSync, spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TEST_FILE = 'src/ux-sim/sim-world/supervisors/RAIL-PASSES-BY-BAD-COMMIT.test.ts';
// The promise itself. The other cases of the file run on their own: the whole file twice in one check took longer than its two minutes.
const PROMISE = 'bad green is passed by|repair releases the entry|expiry releases the build';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-PASSES-BY-BAD-COMMIT',
  title: 'rail passes by named bad commits until repair or expiry',
  async run(ctx) {
    const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
    ctx.recorder.event('bun-test-scene', { file: TEST_FILE, repo });
    const run = spawnSync('bun', ['test', TEST_FILE, '-t', PROMISE], { cwd: repo, encoding: 'utf8', timeout: 240_000 });
    return run.status === 0 ? { ok: true } : simWorldFailure(`bun test exit ${run.status}\n${(run.stdout ?? '').slice(-2000)}\n${(run.stderr ?? '').slice(-2000)}`, 'rail pass-by scene failed');
  },
}];
