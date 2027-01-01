import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './goal-land-repair-66201-proof.js';

test('PR #66201 finished child commit fix and main rename/failure handling survive together', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-66201-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, scenarioId: 'GOAL-LAND-REPAIR-66201-PROOF', seed: 1, recorder: { event() {} } } as never)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
// source: src/ux-sim/sim-world/supervisors/FU-RECOVERY-2BC9A9BF26A6F3EBA896-22894-C1.sim.test.ts
}, 90_000);
