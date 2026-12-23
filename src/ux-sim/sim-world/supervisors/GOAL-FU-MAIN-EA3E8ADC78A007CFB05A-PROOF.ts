import { execFileSync, spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Cell FU-MAIN-EA3E8ADC78A007CFB05A (failure 8ADD62B0A1277DA707CD-118). The E4 dev-bump simulation
// suite (scripts/release-loop/version-dev-bump-e4-sim.test.ts) failed RED because test 2(b) still
// expected the pre-#43608 refusal for an origin/main stranded on an older -dev line, while
// RELEASE-DEV-BUMP-AFTER-TAG healed that case forward (three releases 0.4.5-0.4.7 lost their post-cut
// dev bump to the old refusal). The repair updates the expectation: older -dev line heals forward to
// the target (manifests + bun.lock aligned), an older STABLE main still refuses fail-closed.
// The scene opens real git universes, so the scenario shells out to the existing bun test file
// instead of re-implementing the fleet in-process (same shape as GOAL-RAIL-NOLABEL-INSTALL-STALL-PROOF).
const TEST_FILE = 'scripts/release-loop/version-dev-bump-e4-sim.test.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-EA3E8ADC78A007CFB05A-PROOF',
  title: 'dev-bump heals a stranded older -dev line forward; an older stable main still refuses',
  async run(ctx) {
    const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
    ctx.recorder.event('bun-test-scene', { file: TEST_FILE, repo });
    const run = spawnSync('bun', ['test', TEST_FILE], { cwd: repo, encoding: 'utf8', timeout: 240_000 });
    if (run.status === 0) return { ok: true };
    const diff = `bun test exit ${run.status}\n${(run.stdout ?? '').slice(-2000)}\n${(run.stderr ?? '').slice(-2000)}`;
    return simWorldFailure(diff, 'GOAL-FU-MAIN-EA3E8ADC78A007CFB05A-PROOF bun test failed');
  },
}];
