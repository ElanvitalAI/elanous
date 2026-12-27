import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './grid-review-wave.js';

test('GRID-REVIEW-WAVE scene stays green after the main merge', async () => {
  const scene = simWorldScenarios[0]!;
  const universeRoot = mkdtempSync(join(tmpdir(), 'grid-review-wave-'));
  try {
    const ctx = {
      world: 'fleet',
      scenarioId: scene.id,
      seed: 1,
      engine: 'graph',
      universeRoot,
      recorder: createSimWorldRecorder({ dir: universeRoot, world: 'fleet', scenario: scene.id, engine: 'graph', seed: 1 }),
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
      readProduct: () => { throw new Error('no product read'); },
    } as SimWorldScenarioContext;
    expect(await scene.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
