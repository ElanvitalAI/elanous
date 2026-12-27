import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './GOAL-HETERO-M2-BODY-PARITY-LIVE-PROOF.js';

test('ledger parity rejects missing bodies, simulated live claims and insufficient remote coverage', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'body-ledger-'));
  try {
    const scene = simWorldScenarios[0]!;
    expect(await scene.run({ universeRoot, world: 'worker', engine: 'graph', seed: 1, scenarioId: scene.id,
      random: () => 0.5, recorder: createSimWorldRecorder({ dir: universeRoot, world: 'worker', scenario: scene.id, engine: 'graph', seed: 1 }), device() { throw new Error('Unexpected device'); }, readProduct: () => { throw new Error('Unexpected product read'); } })).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
