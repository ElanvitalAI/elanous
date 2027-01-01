import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { fleetHandoffEvidence } from '../ux-sim/sim-world/supervisors/land-repair-50119-fleet-handoff.js';

test('fleet promotion preserves handoff and cleanup evidence', async () => {
  expect(await fleetHandoffEvidence(tmpdir())).toEqual({
    calls: ['subagent', 'child:L2b:false'], state: 'done',
    left: ['/cow (busy)', '/worktree (locked)'], worktreesLeft: 2,
    promotedFrom: 'L2b', attemptBurned: false,
  });
});
