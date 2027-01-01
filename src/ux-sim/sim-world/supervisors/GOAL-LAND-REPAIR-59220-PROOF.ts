// Git and recovery checks use the real checkout; landing receipts and review are simulated.
import { spawnSync } from 'node:child_process';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const file = 'src/ux-sim/sim-world/supervisors/GOAL-MACHINE-LIFECYCLE-RECOVER-TO-LIVE-PROOF.test.ts';
const original = 'b3f7fe1e535afff2ac75e3e674384fbb800c0c97';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-59220-PROOF',
  title: 'The recovery test passes and only the head with its own receipt reaches landing',
  async run(ctx) {
    const git = (...args: string[]) => spawnSync('git', args, { encoding: 'utf8', timeout: 30000 });
    const head = git('rev-parse', 'HEAD');
    // The history of the old pull request is not asked for: a landing squashes it, so main never holds that commit.
    if (head.status !== 0) return simWorldFailure(head.stderr, 'The checkout must name its head');
    const test = spawnSync('bun', ['test', file], { encoding: 'utf8', timeout: 60000 });
    if (test.status !== 0) return simWorldFailure(String(test.stderr || test.error), 'Recovery test must pass');
    const world = new LandWorld(ctx.seed);
    try {
      const commit = head.stdout.trim();
      const entry = world.add({ number: 59220, head: commit, receiptHead: original, files: [file], terra: { verdict: 'pass', securityFindings: [] } });
      await world.tick();
      if (world.lastClass(59220) !== 'stale-head' || world.merges.size !== 0)
        return simWorldFailure(JSON.stringify(world.ledger()), 'An old receipt must not land the repaired head');
      entry.receiptHead = commit;
      await world.tick();
      await world.tick();
      if (world.merges.get(59220) !== 1 || world.violations.length)
        return simWorldFailure(JSON.stringify(world.ledger()), 'A reviewed repaired head with a matching receipt must land exactly once');
      ctx.recorder.event('land.repair.59220', { head: commit, merges: world.merges.get(59220) });
      return { ok: true };
    } finally { world.dispose(); }
  },
}];
