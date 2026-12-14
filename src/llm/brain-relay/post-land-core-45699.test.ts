import { test } from 'bun:test';
import { tmpdir } from 'node:os';
import { replayRelayPin } from '../../ux-sim/sim-world/land/GOAL-POST-LAND-CORE-45699-PROOF.js';

test('isolated live relay pin skips the capped payer before seating and fallback', async () => {
  await replayRelayPin(tmpdir());
});
