import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expectedSpotGateRam, replaySpotGateRam } from '../ux-sim/sim-world/ops/spot-gate-ram-floor.js';

test('Spot admission and TSC shard attempts follow the RAM floor plus headroom', async () => {
  const universe = mkdtempSync(join(tmpdir(), 'spot-gate-ram-floor-'));
  try {
    expect(await replaySpotGateRam(universe)).toEqual(expectedSpotGateRam);
  } finally {
    rmSync(universe, { recursive: true, force: true });
  }
});
