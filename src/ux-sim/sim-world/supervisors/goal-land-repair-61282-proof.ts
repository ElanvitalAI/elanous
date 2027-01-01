import { join } from 'node:path';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { world } from '../fleet/repair-goals-go-to-subagents.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as unreadable } from './case-repair-ea86b739-5347-1-rest-w1.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-61282-PROOF', title: 'Unreadable lane and protected release branch both hold',
  async run(ctx) {
    const lane = await unreadable[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'lane') });
    if (!lane.ok) return lane;
    const previous = getTestStateRoot();
    setTestStateRoot(join(ctx.universeRoot, 'release-state'));
    try {
      const w = await world(join(ctx.universeRoot, 'release'), { 44: { branch: 'release/protected' } });
      w.deps().ports.hqLaneText = () => null;
      const first = w.placed(), second = w.placed(), row = w.row();
      const got = { first: first.length, second: second.length, status: row.status, why: row.why, wait: row.wait?.why };
      ctx.recorder.event('release-with-unreadable-lane', got);
      if (first.length !== 0 || second.length !== 0 || row.status !== 'carded' || row.why !== 'FLEET-NO-PUSH-FOREIGN-PR: release branch is protected from repair' || row.wait?.why !== 'release branch is held from repair')
        return simWorldFailure('release branch must remain protected when the lane is unreadable', JSON.stringify(got));
      return { ok: true };
    } finally { setTestStateRoot(previous ?? null); }
  },
}];
