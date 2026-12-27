import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './res-patrol-register-goal.js';

test('Guardian registration checks evidence written by RES patrol', async () => {
  const scene = simWorldScenarios[0]!;
  const universeRoot = mkdtempSync(join(tmpdir(), 'res-patrol-register-'));
  try {
    const world = 'guardian';
    const engine = 'graph';
    const seed = 1;
    const recorder = createSimWorldRecorder({ dir: universeRoot, world, scenario: scene.id, engine, seed });
    expect(await scene.run({
      world, engine, seed, scenarioId: scene.id, universeRoot, recorder,
      random: () => { throw new Error('No random inputs expected'); },
      device: () => { throw new Error('No devices expected'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
    })).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
