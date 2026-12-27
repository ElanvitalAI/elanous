import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../ops/lease-extend.js';
import { createSimWorldRecorder } from '../recorder.js';

test('LEASE-EXTEND enforces limits and expires the VM at its extended deadline', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'lease-extend-sim-'));
  const scene = simWorldScenarios[0]!;
  const recorder = createSimWorldRecorder({
    dir: join(universeRoot, 'recording'), world: 'ops', scenario: scene.id, engine: 'graph', seed: 1,
  });
  try {
    expect(await scene.run({
      world: 'ops', scenarioId: scene.id, engine: 'graph', seed: 1, universeRoot, recorder,
      random: () => 0.5,
      device: (id) => { throw new Error(`Unexpected device: ${id}`); },
      readProduct: () => { throw new Error('Unexpected product read'); },
    })).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
