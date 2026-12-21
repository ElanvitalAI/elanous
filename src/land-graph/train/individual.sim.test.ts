import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stallProof } from '../../ux-sim/sim-world/supervisors/GOAL-TRAIN-STALL-INDIVIDUAL-LANE-PROOF.js';

test('TRAIN-STALL-INDIVIDUAL-LANE through serveQueue', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'individual-'));
  try {
    expect(await stallProof(universeRoot)).toEqual({
      early: false, recovering: true, individual: [1, 2, 3, 4, 5], train: [6, 7, 8, 9, 10, 13],
      repairs: [11], reviews: [1, 2, 3, 4, 5], parallel: true, parked: [12],
      opened: 1, closed: 1, landed: 5, counted: 5,
    });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
