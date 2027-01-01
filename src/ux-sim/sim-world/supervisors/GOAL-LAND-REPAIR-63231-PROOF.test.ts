import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-63231-PROOF.js';

test('repair proof exercises the real app health scene', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'repair-63231-'));
  try {
    const scenario = simWorldScenarios[0]!;
    const result = await scenario.run({
      world: 'supervisors', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot,
      recorder: createSimWorldRecorder({ dir: universeRoot, world: 'supervisors', scenario: scenario.id, engine: 'legacy', seed: 1 }),
      random: () => 0,
      readProduct: () => { throw new Error('Unexpected product read'); },
      device: () => { throw new Error('Unexpected device'); },
    });
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
