// Reproduce the identified RECOVERY test on main: the inbox id binds the original test name,
// then the same real repair scene is replayed with fake git remotes under the isolated universe.
import { join } from 'node:path';
import { recordFailure } from '../../../kit/failure-inbox/index.js';
import { repairScene } from '../supervisors/FLEET-BATCH-PR-REPAIR-NO-COMMIT.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-8C7111B1EE216B0F76B3',
  title: 'Reproduce RECOVERY failure on current main',
  async run(ctx) {
    const test = 'src/ux-sim/sim-world/supervisors/FLEET-BATCH-PR-REPAIR-NO-COMMIT.sim.test.ts > supervisors/FLEET-BATCH-PR-REPAIR-NO-COMMIT passes and is registered green';
    const id = recordFailure(test, { kind: 'test', ref: test, by: 'sim' }, join(ctx.universeRoot, 'inbox'), 1800000000000);
    if (id !== 'DF70F7093B597AC34062-0') return simWorldFailure(`identity: ${id}`, 'failure identity mismatch');
    const { observed } = await repairScene(join(ctx.universeRoot, 'reproduction'));
    const success = { state: 'done', result: true, noCommitReached: false, marked: true, parentIsPrHead: true, proofOnBranch: true, fixOnBranch: true };
    const expected = {
      walk: { status: 'done', tail: ['main-sync', 'worktree-completed'], stage: 'worktree-completed', lastStepOk: true },
      replay: { 45814: success, 45857: success, 45910: success, 45934: success, 45959: success },
      failed: { state: 'blocked', remoteUnchanged: true, stranded: true, keptOnBranch: true },
      moved: { state: 'blocked', ownerKept: true, named: true },
      merged: { state: 'blocked', remoteUnchanged: true, named: true },
      commitFails: { state: 'blocked', remoteUnchanged: true, named: true, dirtyKept: true },
      foreignMove: { state: 'blocked', ownerHead: true, named: true, noResult: true },
      foreignFetched: { state: 'blocked', ownerHead: true, named: true, noResult: true },
      plain: { openPr: true, repairBase: false, prBranchesUnchanged: true },
    };
    ctx.recorder.event('reproduction', { id, observed });
    if (JSON.stringify(observed) !== JSON.stringify(expected)) return simWorldFailure(JSON.stringify(observed), 'reproduction differs from literals');
    return { ok: true };
  },
}];
