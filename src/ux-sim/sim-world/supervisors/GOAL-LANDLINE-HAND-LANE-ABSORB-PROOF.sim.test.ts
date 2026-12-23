import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLandlineHandLaneRegression } from '../ops/landline-hand-lane-absorb.js';
import type { SimWorldScenarioContext } from '../types.js';

test('LANDLINE-HAND-LANE-ABSORB owner result files ride the land-batch train through the four hand-lane gates', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'landline-absorb-'));
  try {
    const result = await runLandlineHandLaneRegression({
      seed: 1,
      scenarioId: 'GOAL-LANDLINE-HAND-LANE-ABSORB-PROOF',
      universeRoot,
      recorder: { event() {}, step() {} } as unknown as SimWorldScenarioContext['recorder'],
    } as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
