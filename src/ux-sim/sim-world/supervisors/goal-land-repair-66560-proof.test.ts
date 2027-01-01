import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios } from './goal-land-repair-66560-proof.js';

test('tracked fixtures and failed-copy expiry coexist', async () => {
  const universeRoot = mkdtempSync(join(process.cwd(), '.proof-66560-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, scenarioId: 'GOAL-LAND-REPAIR-66560-PROOF', seed: 1, recorder: { event() {} } } as never)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
// source: src/ux-sim/sim-world/supervisors/goal-land-repair-66201-proof.test.ts
}, 90_000);
