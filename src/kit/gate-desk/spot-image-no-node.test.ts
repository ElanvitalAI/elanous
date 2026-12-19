import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { spotNodeProof } from '../../ux-sim/sim-world/supervisors/GOAL-SPOT-IMAGE-NO-NODE-PROOF.js';

test('AWS boot rejects a bad digest, installs pinned Node and restores pregate eligibility', () => {
  expect(spotNodeProof(tmpdir())).toEqual({ rejected: true, missing: false, installed: true });
});
