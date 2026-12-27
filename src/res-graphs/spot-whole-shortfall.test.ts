import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spotWorld } from '../ux-sim/sim-world/fleet/guardian-spot-workers.js';

test('one planning round buys eight missing workers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-eight-'));
  const waitPerSlot = 82; // synthetic eight-worker shortfall
  const fixtureSlots = 1;
  const w = spotWorld(root, { firstTries: 10, gateMinutes: 9, stageSlots: () => ({ stages: { land: { blocked: 'host-room', cap: fixtureSlots, kpi: { waitPerSlot } } } }) });
  try {
    w.setPressure(true);
    await w.walk('guardian-spot-workers');
    expect(w.calls.filter(c => c.startsWith('launch:'))).toHaveLength(8);
  } finally { w.restoreEnv(); rmSync(root, { recursive: true, force: true }); }
});
