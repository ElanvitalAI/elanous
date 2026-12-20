import { test } from 'bun:test';
import { tmpdir } from 'node:os';
import { spotTailnetProof } from '../../ux-sim/sim-world/supervisors/GOAL-SPOT-TAILNET-EPHEMERAL-TAG-ACL-PROOF.js';

test('spot launches use the ephemeral identity and only permanent peers vote on HQ outages', () => {
  spotTailnetProof(tmpdir());
});
